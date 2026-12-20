"""E1a. Offline SmartDNS domain filtering experiment, never a production resolver."""
from contextlib import contextmanager
import os
from pathlib import Path
import platform
import re
import socket
import socketserver
import struct
import subprocess
import tempfile
import threading
import time

import guard
import smart

CHILD = 'sub.' + guard.AD
ANSWERS = {1: guard.IP, 28: socket.inet_pton(socket.AF_INET6, '2001:db8::27')}
BASE = (guard.AD + '\n').encode('ascii')
EXPANDED = BASE + (guard.EXTRA + '\n').encode('ascii')


def question(name, kind):
    return guard.question(name)[:-4] + struct.pack('!HH', kind, 1)


class Stock(socketserver.BaseRequestHandler):
    """Allow only the test zone on loopback. No forwarding."""
    def handle(self):
        packet, udp = self.request
        self.server.seen.append(packet[12:])
        for name in (guard.GOOD, guard.AD, guard.EXTRA, CHILD):
            for kind, ip in ANSWERS.items():
                q = question(name, kind)
                if packet[12:12+len(q)].lower() == q:
                    reply = packet[:2] + struct.pack('!5H', 0x8180, 1, 1, 0, 0) + q
                    reply += struct.pack('!HHHIH', 0xc00c, kind, 1, 60, len(ip)) + ip
                    udp.sendto(reply, self.client_address)
                    return


def query(name, kind, *, tcp=False, endpoint=smart.BIND):
    q = question(name, kind)
    packet = struct.pack('!6H', 1928, 0x100, 1, 0, 0, 0) + q
    with socket.socket(type=socket.SOCK_STREAM if tcp else socket.SOCK_DGRAM) as sock:
        sock.settimeout(1)
        sock.connect(endpoint)
        if tcp:
            sock.sendall(struct.pack('!H', len(packet)) + packet)
            with sock.makefile('rb') as stream:
                size, = struct.unpack('!H', stream.read(2))
                reply = stream.read(size)
                assert len(reply) == size
        else:
            sock.send(packet)
            reply = sock.recv(4096)
    ident, flags, questions, answers, authority = struct.unpack_from('!5H', reply)
    assert ident == 1928 and flags & 0x8200 == 0x8000 and questions == 1
    assert reply[12:len(packet)] == q
    if answers:
        assert answers == 1 and flags & 15 == 0 and reply.endswith(ANSWERS[kind])
        return 'address'
    assert flags & 15 in (0, 3) and authority == 1, reply
    record = len(packet)
    while reply[record] and reply[record] < 64:
        record += reply[record] + 1
    record += 2 if reply[record] & 0xc0 == 0xc0 else 1
    assert struct.unpack_from('!HH', reply, record) == (6, 1), reply
    return 'blocked'


def listeners():
    # This network namespace contains only the UDP stub, test client and DNS candidate.
    tcp = []
    for table in ('tcp', 'tcp6'):
        path = Path('/proc/net') / table
        if path.exists():
            tcp += [row.split()[1] for row in path.read_text().splitlines()[1:] if row.split()[3] == '0A']
    return tcp


def config(data, digest):
    if not 0 < len(data) <= 65536 or guard.sha(data) != digest or not data.endswith(b'\n'):
        raise ValueError('bad rule file')
    names = data[:-1].decode('ascii').split('\n')
    if not 0 < len(names) <= 2048 or len(set(names)) != len(names) or not all(
            re.fullmatch(r'[a-z0-9]{1,40}\.gs7\.test', name) for name in names):
        raise ValueError('bad rule')
    return f'''bind {smart.BIND[0]}:{smart.BIND[1]}
bind-tcp {smart.BIND[0]}:{smart.BIND[1]}
server {smart.UPSTREAM[0]}:{smart.UPSTREAM[1]}
cache-size 0
cache-persist no
prefetch-domain no
serve-expired no
dualstack-ip-selection no
speed-check-mode none
log-level off
audit-enable no
''' + ''.join(f'address /{name}/#\n' for name in names)


@contextmanager
def running(root, path):
    proc = subprocess.Popen([root/'libc.so', '--library-path', str(root), root/'smartdns',
                             '-f', '-p', '-', '-c', path], cwd=root, env={'HOME': str(root)},
                            stdin=subprocess.DEVNULL)
    try:
        for _ in range(80):
            if proc.poll() is not None:
                raise RuntimeError('early exit')
            try:
                with socket.create_connection(smart.BIND, timeout=.2):
                    break
            except OSError:
                time.sleep(.05)
        else:
            raise TimeoutError('no DNS listener')
        assert listeners() == [f'0100007F:{smart.BIND[1]:04X}'], listeners()
        yield proc
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
        assert not listeners()


def health(server, expanded):
    for tcp in (False, True):
        for kind in ANSWERS:
            for name in (guard.AD, CHILD, guard.GOOD, guard.EXTRA):
                before = len(server.seen)
                blocked = name in (guard.AD, CHILD) or (expanded and name == guard.EXTRA)
                answer = query(name, kind, tcp=tcp)
                if answer != ('blocked' if blocked else 'address'):
                    raise RuntimeError(f'wrong result for {name}')
                assert len(server.seen) == before + (0 if blocked else 1), (name, kind, tcp)
    assert listeners() == [f'0100007F:{smart.BIND[1]:04X}']


def exercise(root, server):
    active, stage = root/'active.conf', root/'next.conf'
    states = []

    def record(state):
        states.append(state)
        print('filter:', state, flush=True)

    def update(data, digest, expanded):
        try:
            candidate = config(data, digest)
        except ValueError:
            record('update_rejected')
            return
        stage.write_text(candidate, encoding='ascii')
        try:
            with running(root, stage):
                health(server, expanded)
            stage.replace(active)
            record('candidate_verified')
        except (RuntimeError, OSError):
            record('candidate_failed')
            if not active.exists():
                raise
        finally:
            stage.unlink(missing_ok=True)

    update(BASE, guard.sha(BASE), False)
    saved = active.read_bytes()
    with running(root, active) as proc:
        health(server, False)
        for bad, digest in [(EXPANDED, guard.sha(BASE)), (b'', guard.sha(b''))]:
            update(bad, digest, True)
        for bad in (BASE*2, b'news.gs7.test\nbind :53\n', BASE[:-1], b'a'*65536+b'\n'):
            update(bad, guard.sha(bad), True)
        assert states[-6:] == ['update_rejected']*6 and active.read_bytes() == saved
        health(server, False)
        proc.kill()
        assert proc.wait(timeout=3) == -9
    assert query(guard.AD, 1, endpoint=smart.UPSTREAM) == 'address'
    record('filter_down_unfiltered')
    # A valid but overbroad candidate blocks the health-check domain.
    wrong = EXPANDED + (guard.GOOD+'\n').encode('ascii')
    update(wrong, guard.sha(wrong), True)
    assert states[-1] == 'candidate_failed' and active.read_bytes() == saved
    with running(root, active):
        health(server, False)
        record('previous_rules_restored')
    update(EXPANDED, guard.sha(EXPANDED), True)
    assert states[-1] == 'candidate_verified'
    with running(root, active) as proc:
        health(server, True)
        status = Path(f'/proc/{proc.pid}/status').read_text()
        print('VmRSS KiB', re.search(r'VmRSS:\s+(\d+)', status)[1], flush=True)
        record('expanded_rules_active')
    assert query(guard.AD, 1, endpoint=smart.UPSTREAM) == 'address'
    assert not stage.exists()
    record('stopped_unfiltered')


def main():
    if not __debug__ or os.getuid() != 65534 or platform.machine() != 'aarch64' or socket.if_nameindex() != [(1, 'lo')]:
        raise SystemExit('isolated ARM64 test container required')
    os.umask(0o077)
    with tempfile.TemporaryDirectory() as tmp, socketserver.UDPServer(smart.UPSTREAM, Stock) as server:
        root = Path(tmp)
        smart.unpack(Path('/input.tar.gz'), root)
        assert not listeners()
        server.seen = []
        worker = threading.Thread(target=server.serve_forever)
        worker.start()
        try:
            exercise(root, server)
        finally:
            server.shutdown()
            worker.join()
    print('PASS SmartDNS DNS-only filtering, UDP/TCP A/AAAA, no other TCP listeners, rollback and restart')


if __name__ == '__main__':
    main()
