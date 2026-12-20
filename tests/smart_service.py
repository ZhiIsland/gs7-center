"""E3 root supervisor and real SmartDNS. Run with python3 -B tests/smart_service.py."""
from pathlib import Path
import fcntl
import hashlib
import json
import os
import re
import signal
import socket
import struct
import subprocess
import sys
import threading
import time

ROOT = Path(__file__).resolve().parent.parent
BIND = ('127.0.0.1', 15453)
UPSTREAM = ('127.0.0.1', 15454)
DEV = 'gs7-dev:arm64'
TEST = 'gs7-58624:audit'


def isolated():
    base = ['docker', 'run', '--rm', '--pull=never', '--network=none', '--read-only',
            '--platform=linux/arm64', '--cap-drop=ALL', '--security-opt=no-new-privileges',
            '--pids-limit=64', '--memory=192m', '--tmpfs=/tmp:rw,exec,nosuid,nodev,size=72m,mode=1777']
    from smart_install import zlib_headers
    archive = ROOT/'plugins/smartdns/.local/smartdns.tar.gz'
    assert archive.is_file() and not archive.is_symlink()
    headers = zlib_headers()
    binaries = subprocess.check_output([
        *base, '-i', '-v', f'{ROOT}/src:/src:ro',
        '-v', f'{ROOT}/tools/smart_install.c:/install.c:ro',
        '-v', f'{ROOT}/tools/smart_service.c:/service.c:ro',
        DEV, 'sh', '-ec', r"""
        cd /tmp
        if test ! -e /usr/include/zlib.h; then tar xof -; fi
        for tool in install service; do
            cc -std=c11 -Wall -Wextra -Werror -Os -I/src -I. -DGS_HOME='"/tmp/home"' \
                /$tool.c -lcrypto -l:libz.so.1 -o "$tool"
        done
        build() {
            cc -std=c11 -Wall -Wextra -Werror -Os -I. -I/src -DGS_HOME='"/tmp/home"' \
                -DGS_SMART_TRIAL_ONLY=1 /service.c -lcrypto "$@"
        }
        cat >rules.c <<'C'
#define _GNU_SOURCE
#include "smart_files.h"
#include "filter_rules.h"
int main(void){
 return gs_filter_rules(stdout,"set 00000000000000000000000000000000\nads.example.com\ntracker.example.org")!=0;
}
C
        cc -std=c11 -Wall -Wextra -Werror -Os -I/src -DGS_HOME='"/tmp/home"' rules.c -lcrypto -o rules
        sed 's|address /%s.invalid/#|address /%s.invalid/192.0.2.42|' /service.c >broken.c
        cc -std=c11 -Wall -Wextra -Werror -Os -I/src -DGS_HOME='"/tmp/home"' broken.c -lcrypto -o broken
        build -o trial
        build -DSMART_TRIAL_SECONDS=3 -o short
        sed 's/cache-size 128/cache-size 0/' /src/smart_service.h >smart_service.h
        build -o uncached
        cp /lib/ld-musl-aarch64.so.1 /usr/lib/libcrypto.so.3 /usr/lib/libz.so.1 .
        tar cf - install service trial short uncached rules broken ld-musl-aarch64.so.1 libcrypto.so.3 libz.so.1
        """], input=headers, timeout=120)
    subprocess.run([*base, '-i', '--init', '--cap-add=CHOWN', '--cap-add=SETUID',
                    '--cap-add=SETGID', '--cap-add=KILL',
                    '-v', f'{archive}:/input.tar.gz:ro', '-v', f'{Path(__file__).resolve()}:/case.py:ro',
                    TEST, 'sh', '-ec', 'mkdir /tmp/bin; cd /tmp/bin; tar xf -; timeout 50 python3 -B /case.py guest'],
                   input=binaries, check=True, timeout=180)


def call(tool, args, expected, *, data=None, user=0):
    cmd = ['./ld-musl-aarch64.so.1', '--library-path', '.', './'+tool, *args]
    # Apply limits only in the launcher after the mock server thread has exited.
    controlled = tool in ('trial', 'short', 'uncached', 'broken')
    if controlled:
        assert threading.active_count() == 1
    proc = subprocess.run(cmd, input=data, capture_output=True, timeout=8, user=user,
                          preexec_fn=trial_limits if controlled else None)
    reply = json.loads(proc.stdout)
    if controlled:
        assert proc.returncode == (2 if expected == 'usage' else 0 if expected in ('stopped', 'trial', 'filter', 'degraded') else 1), (tool, args, expected, reply)
        assert proc.stdout == (json.dumps(reply, separators=(',', ':'))+'\n').encode()
        if expected in ('trial', 'filter', 'degraded'):
            key = 'filterVerified' if args[0].startswith('filter') else 'cacheVerified'
            assert reply == {'ok': True, 'state': expected, key: expected != 'degraded'}, reply
            return
    ok = expected in ('running', 'stopped', 'installed', 'verified', 'absent', 'degraded')
    assert (proc.returncode == 0) == ok and reply == {
        'ok': ok, 'state' if ok else 'error': expected}, (args, expected, proc.returncode, reply)


def answer(sock, stop, silent):
    sock.settimeout(.1)
    while not stop.is_set():
        try:
            query, peer = sock.recvfrom(1024)
        except socket.timeout:
            continue
        if silent.is_set() or not re.fullmatch(b'\x10[a-f0-9]{16}\x07invalid\x00\x00\x01\x00\x01', query[12:42]):
            continue
        sock.sendto(query[:2]+struct.pack('!5H', 0x8180, 1, 1, 0, 0)+query[12:42]+
                    struct.pack('!HHHIH4B', 0xc00c, 1, 1, 10, 4, 192, 0, 2, 42), peer)


def verify_identity(uid=48733):
    pids = []
    for path in Path('/proc').glob('[0-9]*/status'):
        try:
            status = path.read_text()
        except FileNotFoundError:
            continue
        if not re.search(rf'^Uid:\s+{uid}\b', status, re.M):
            continue
        for key in ('Uid', 'Gid'):
            assert re.search(rf'^{key}:(.*)$', status, re.M)[1].split() == [str(uid)]*4
        assert not re.search(r'^Groups:(.*)$', status, re.M)[1].strip()
        assert re.search(r'^NoNewPrivs:\s+1$', status, re.M)
        assert re.search(r'^CapEff:\s+0+$', status, re.M)
        pids.append(int(path.parent.name))
    assert len(pids) == 1
    for protocol in ('udp', 'tcp', 'udp6', 'tcp6'):
        rows = [line.split() for line in Path('/proc/net', protocol).read_text().splitlines()[1:]]
        actual = [r[1] for r in rows if r[7] == str(uid) and r[3] in ('07', '0A')]
        port = {48733: 15453, 48735: 15454, 48734: 15455, 48736: 15456}[uid]
        expected = [] if '6' in protocol or (uid in (48735, 48736) and protocol == 'tcp') else [f'0100007F:{port:04X}']
        assert actual == expected, (protocol, actual)
    return pids[0]


def trial_limits():
    # A launcher with tighter soft AND hard limits must continue to work.
    import resource
    resource.setrlimit(resource.RLIMIT_AS, (96 << 20, 100 << 20))


def trial_checks():
    call('trial', ['start'], 'usage')
    call('trial', ['trial', 'example.invalid'], 'denied')
    for address in [BIND, UPSTREAM]:
        for kind in [socket.SOCK_STREAM, socket.SOCK_DGRAM]:
            with socket.socket(type=kind) as owner:
                owner.bind(address)
                if kind == socket.SOCK_STREAM:
                    owner.listen()
                call('trial', ['trial'], 'conflict')
                assert owner.getsockname() == address
    # An upstream response to both queries is not a cache hit.
    call('uncached', ['trial'], 'unavailable')
    call('trial', ['trial'], 'trial')
    child = verify_identity()
    responder = verify_identity(48735)
    for pid in (child, responder):
        limits = Path('/proc', str(pid), 'limits').read_text()
        found = re.search(r'^Max address space\s+(\d+)\s+(\d+)', limits, re.M)
        assert found and tuple(map(int, found.groups())) == (96 << 20, 96 << 20)
    call('trial', ['status'], 'trial')
    call('trial', ['trial'], 'conflict')
    call('install', ['remove'], 'busy')
    with socket.socket(type=socket.SOCK_DGRAM) as client:
        client.settimeout(.2)
        query = struct.pack('!6H', 27, 256, 1, 0, 0, 0) + b'\x10aaaaaaaaaaaaaaaa\x07invalid\x00\x00\x01\x00\x01'
        client.sendto(query, UPSTREAM)
        try:
            client.recv(256)
            raise AssertionError('unexpected response outside the active probe')
        except socket.timeout:
            pass
    os.kill(responder, signal.SIGSTOP)
    call('trial', ['status'], 'degraded')
    os.kill(responder, signal.SIGCONT)
    call('trial', ['status'], 'trial')
    call('trial', ['stop'], 'stopped')
    assert not any(Path('/proc', str(p)).exists() for p in (child, responder))
    for victim in [48733, 48735, None]:
        call('short', ['trial'], 'trial')
        pids = {uid: verify_identity(uid) for uid in (48733, 48735)}
        if victim:
            os.kill(pids[victim], signal.SIGKILL)
        for _ in range(110):
            if not any(Path('/proc', str(p)).exists() for p in pids.values()) and not list(Path('/tmp').glob('.gs7-cache.*')):
                break
            time.sleep(.05)
        else:
            raise AssertionError('cache or fixture did not exit')
        call('short', ['status'], 'stopped')
    print('PASS E3c cache hit, no-cache refusal, fixture isolation, both child exits and bounded trial cleanup')


def stalled_trials():
    # A blocked DNS child still owns its listening sockets. Require working
    # DNS replies before reporting healthy, and keep the other trial usable.
    for uid, status, healthy, stop, peer, peer_state in (
            (48733, 'status', 'trial', 'stop', 'filter-status', 'filter'),
            (48734, 'filter-status', 'filter', 'filter-stop', 'status', 'trial')):
        pid = verify_identity(uid)
        for terminate in (False, True):
            os.kill(pid, signal.SIGSTOP)
            stopped = False
            try:
                call('trial', [status], 'degraded')
                call('trial', [peer], peer_state)
                if terminate:
                    call('trial', [stop], 'stopped')
                    assert not Path('/proc', str(pid)).exists()
                    stopped = True
                    call('trial', [status], 'stopped')
                    call('trial', [peer], peer_state)
                    call('trial', [healthy], healthy)
            finally:
                if not stopped and Path('/proc', str(pid)).exists():
                    os.kill(pid, signal.SIGCONT)
            call('trial', [status], healthy)
    print('PASS E3f stalled filter and cache: peer isolation, resume, forced stop and fresh trial')


def filter_checks():
    call('trial', ['filter-status'], 'stopped')
    call('trial', ['filter'], 'package')
    call('trial', ['filter', 'ads.example.com'], 'denied')
    subprocess.run(['./ld-musl-aarch64.so.1', '--library-path', '.', './rules'],
                   check=True, capture_output=True, timeout=5)
    for port in (15455, 15456):
        for kind in (socket.SOCK_DGRAM, socket.SOCK_STREAM):
            with socket.socket(type=kind) as owner:
                owner.bind(('127.0.0.1', port))
                if kind == socket.SOCK_STREAM:
                    owner.listen()
                call('trial', ['filter'], 'conflict')
    call('broken', ['filter'], 'unavailable')
    call('trial', ['trial'], 'trial')
    call('trial', ['filter'], 'filter')
    call('trial', ['filter'], 'conflict')
    for uid in (48733, 48734, 48735, 48736):
        verify_identity(uid)
    stalled_trials()
    stage, = Path('/tmp').glob('.gs7-filter.*')
    config = (stage/'cache.conf').read_bytes()
    assert b'example' not in config and len(set(re.findall(rb'address /([0-9a-f]{16})\.invalid/#', config))) == 2
    with Path('/tmp/home/filter/lock').open('rb') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            raise AssertionError('filter rules unlocked during trial')
        except BlockingIOError:
            pass
        call('trial', ['filter-status'], 'filter')
        call('trial', ['status'], 'trial')
        call('trial', ['stop'], 'stopped')
        call('trial', ['filter-status'], 'filter')
        call('install', ['remove'], 'busy')
        responder = verify_identity(48736)
        os.kill(responder, signal.SIGSTOP)
        call('trial', ['filter-status'], 'degraded')
        os.kill(responder, signal.SIGCONT)
        call('trial', ['filter-status'], 'filter')
        call('trial', ['filter-stop'], 'stopped')
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    assert not stage.exists()
    call('trial', ['trial'], 'trial')
    for victim in (48734, 48736, None):
        call('short', ['filter'], 'filter')
        pids = {uid: verify_identity(uid) for uid in (48734, 48736)}
        if victim:
            os.kill(pids[victim], signal.SIGKILL)
        for _ in range(110):
            if not any(Path('/proc', str(pid)).exists() for pid in pids.values()) and not list(Path('/tmp').glob('.gs7-filter.*')):
                break
            time.sleep(.05)
        else:
            raise AssertionError('filter or fixture did not exit')
        call('trial', ['filter-status'], 'stopped')
        call('trial', ['status'], 'trial')
    call('trial', ['stop'], 'stopped')
    print('PASS E3c2 independent filter and cache, A/AAAA denial and pass, private rules, failures and cleanup')


def guest():
    assert Path.cwd() == Path('/tmp/bin') and os.getuid() == 0
    assert set(os.listdir('/sys/class/net')) == {'lo'}
    resolver = Path('/etc/resolv.conf').read_bytes()
    call('service', ['start'], 'package')
    call('service', ['start', '127.0.0.1:15453'], 'denied')
    call('service', ['restart'], 'usage')
    call('install', ['install'], 'installed', data=Path('/input.tar.gz').read_bytes())
    packages = Path('/tmp/home/smartdns')
    def snapshot():
        return {p.name: (p.stat().st_ino, p.stat().st_mode, hashlib.sha256(p.read_bytes()).digest())
                for p in packages.iterdir()}
    saved = snapshot()
    library = packages/'libgcc_s.so.1'
    original = library.read_bytes()
    library.chmod(0o600)
    library.write_bytes(bytes([original[0] ^ 1]) + original[1:])
    library.chmod(0o400)
    call('service', ['start'], 'package')
    library.chmod(0o600)
    library.write_bytes(original)
    library.chmod(0o400)
    assert snapshot() == saved
    for kind in (socket.SOCK_DGRAM, socket.SOCK_STREAM):
        with socket.socket(type=kind) as owner:
            owner.bind(BIND)
            if kind == socket.SOCK_STREAM:
                owner.listen()
            call('service', ['start'], 'conflict')
            assert owner.getsockname() == BIND
    with socket.socket(type=socket.SOCK_DGRAM) as upstream:
        upstream.bind(UPSTREAM)
        stop, silent = threading.Event(), threading.Event()
        thread = threading.Thread(target=answer, args=(upstream, stop, silent), daemon=True)
        thread.start()
        try:
            call('service', ['status'], 'stopped')
            silent.set()
            call('service', ['start'], 'unavailable')
            assert not list(Path('/tmp').glob('.gs7-cache.*'))
            call('service', ['status'], 'stopped')
            silent.clear()
            call('service', ['start'], 'running')
            verify_identity()
            call('service', ['status'], 'running')
            call('service', ['stop'], 'denied', user=48733)
            call('service', ['start'], 'conflict')
            call('install', ['remove'], 'busy')
            silent.set()
            call('service', ['status'], 'degraded')
            silent.clear()
            call('service', ['status'], 'running')
            call('service', ['stop'], 'stopped')
            call('service', ['status'], 'stopped')
            assert not list(Path('/tmp').glob('.gs7-cache.*'))
            # Only this container's uniquely identified non-root cache.
            call('service', ['start'], 'running')
            pid = verify_identity()
            os.kill(pid, signal.SIGKILL)
            for _ in range(80):
                if not Path('/proc', str(pid)).exists() and not list(Path('/tmp').glob('.gs7-cache.*')):
                    break
                time.sleep(.05)
            else:
                raise AssertionError('cache child or private staging directory survived exit')
            call('service', ['status'], 'stopped')
            assert snapshot() == saved
        finally:
            stop.set()
            thread.join(timeout=1)
    trial_checks()
    filter_checks()
    assert snapshot() == saved
    call('install', ['remove'], 'absent')
    assert Path('/etc/resolv.conf').read_bytes() == resolver
    print('PASS E3 SmartDNS on loopback, isolated identity, DNS health, port conflicts, uninstall lock, restart and crash cleanup')


if __name__ == '__main__':
    if len(sys.argv) == 1:
        isolated()
    elif sys.argv[1:] == ['guest'] and Path(__file__) == Path('/case.py'):
        guest()
    else:
        raise SystemExit(2)
