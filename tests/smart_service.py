"""E3 root supervisor and real SmartDNS. Run with python3 -B tests/smart_service.py."""
from pathlib import Path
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
        cp /lib/ld-musl-aarch64.so.1 /usr/lib/libcrypto.so.3 /usr/lib/libz.so.1 .
        tar cf - install service ld-musl-aarch64.so.1 libcrypto.so.3 libz.so.1
        """], input=headers, timeout=120)
    subprocess.run([*base, '-i', '--init', '--cap-add=CHOWN', '--cap-add=SETUID',
                    '--cap-add=SETGID', '--cap-add=KILL',
                    '-v', f'{archive}:/input.tar.gz:ro', '-v', f'{Path(__file__).resolve()}:/case.py:ro',
                    TEST, 'sh', '-ec', 'mkdir /tmp/bin; cd /tmp/bin; tar xf -; timeout 50 python3 -B /case.py guest'],
                   input=binaries, check=True, timeout=180)


def call(tool, args, expected, *, data=None, user=0):
    cmd = ['./ld-musl-aarch64.so.1', '--library-path', '.', './'+tool, *args]
    proc = subprocess.run(cmd, input=data, capture_output=True, timeout=8, user=user)
    reply = json.loads(proc.stdout)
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


def verify_identity():
    pids = []
    for path in Path('/proc').glob('[0-9]*/status'):
        try:
            status = path.read_text()
        except FileNotFoundError:
            continue
        if not re.search(r'^Uid:\s+48733\b', status, re.M):
            continue
        for key in ('Uid', 'Gid'):
            assert re.search(rf'^{key}:(.*)$', status, re.M)[1].split() == ['48733']*4
        assert not re.search(r'^Groups:(.*)$', status, re.M)[1].strip()
        assert re.search(r'^NoNewPrivs:\s+1$', status, re.M)
        assert re.search(r'^CapEff:\s+0+$', status, re.M)
        pids.append(int(path.parent.name))
    assert len(pids) == 1
    for protocol in ('udp', 'tcp', 'udp6', 'tcp6'):
        rows = [line.split() for line in Path('/proc/net', protocol).read_text().splitlines()[1:]]
        actual = [r[1] for r in rows if r[7] == '48733' and r[3] in ('07', '0A')]
        assert actual == ([] if '6' in protocol else [f'0100007F:{BIND[1]:04X}']), (protocol, actual)
    return pids[0]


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
            call('install', ['remove'], 'absent')
        finally:
            stop.set()
            thread.join(timeout=1)
    assert Path('/etc/resolv.conf').read_bytes() == resolver
    print('PASS E3 SmartDNS on loopback, isolated identity, DNS health, port conflicts, uninstall lock, restart and crash cleanup')


if __name__ == '__main__':
    if len(sys.argv) == 1:
        isolated()
    elif sys.argv[1:] == ['guest'] and Path(__file__) == Path('/case.py'):
        guest()
    else:
        raise SystemExit(2)
