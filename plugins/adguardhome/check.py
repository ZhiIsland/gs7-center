"""Offline-only ARM64 service fixture. Run via check.sh in an isolated container."""
import hashlib
import os
from pathlib import Path
import platform
import re
import socket
import socketserver
import struct
import subprocess
import tarfile
import tempfile
import threading
import time

BUNDLE = Path('/bundle.tar.gz')
ARCHIVE_SHA = '811d8c8a0ef66cc2950b98b0becf62d2f065b0306d2d8b5fba4f60c763ea0835'
CLIENT_SHA = '49f6fa9e406156c74f9f2c76e45c9a9cde05d07f69bae5d3343541e034c30a92'
HOST = '127.0.0.1'
PORT = 19853
IP = socket.inet_aton('192.0.2.27')
AD = 'ad.gs7.test'
GOOD = 'news.gs7.test'
EXTRA = 'ad1022.gs7.test'
CONFIG = """schema_version: 35
http:
  address: 127.0.0.1:19882
users: []
dns:
  bind_hosts: [127.0.0.1]
  port: 19853
  upstream_dns: ["127.0.0.1:53"]
  bootstrap_dns: [127.0.0.1]
  use_private_ptr_resolvers: false
  ratelimit: 0
  cache_enabled: false
filtering:
  protection_enabled: true
  filtering_enabled: true
  blocking_mode: nxdomain
  filters_update_interval: 0
filters: []
querylog:
  enabled: false
  file_enabled: false
statistics:
  enabled: false
log:
  enabled: true
user_rules:
"""


def require(ok, message):
    if not ok:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def install(root):
    require(BUNDLE.stat().st_size == 11703993 and sha(BUNDLE.read_bytes()) == ARCHIVE_SHA,
            'expected the official v1.0.2 Linux ARM64 bundle')
    with tarfile.open(BUNDLE, 'r:gz') as bundle:
        entry = bundle.getmember('./AdGuardHome/AdGuardHome')
        require(entry.isfile() and entry.size == 33620128, 'unexpected client')
        data = bundle.extractfile(entry).read()
    require(sha(data) == CLIENT_SHA and data[:6] == b'\x7fELF\x02\x01'
            and data[18:20] == b'\xb7\x00', 'invalid ARM64 client')
    program = root / 'AdGuardHome'
    program.write_bytes(data)
    program.chmod(0o500)
    return program


def apply_rules(program, data, expected, *, work=None):
    work = work or program.parent
    # Only fixed test domains. Reject partial, unexpected and excessively large updates.
    require(0 < len(data) <= 65536 and sha(data) == expected, 'rule digest or size')
    names = data.decode('ascii').splitlines()
    require(0 < len(names) <= 2048 and all(
        re.fullmatch(r'[a-z0-9]{1,40}\.gs7\.test', name) for name in names), 'rule format')
    candidate = work / 'candidate.yaml'
    try:
        candidate.write_text(CONFIG + ''.join(f'  - "||{name}^"\n' for name in names))
        subprocess.run([program, '-w', work, '-c', candidate, '--check-config',
                        '--no-check-update'], check=True, capture_output=True, timeout=8)
        candidate.replace(work / 'config.yaml')
    finally:
        candidate.unlink(missing_ok=True)


def question(name):
    return b''.join(bytes([len(part)]) + part.encode() for part in name.split('.')) + b'\0\0\1\0\1'


class Resolver(socketserver.BaseRequestHandler):
    def handle(self):
        packet, udp = self.request
        # Stub resolver knows only this offline zone and has no upstream.
        for name in (GOOD, AD, EXTRA):
            q = question(name)
            if packet[12:12+len(q)] == q:
                self.server.queries.append(name)
                udp.sendto(packet[:2] + struct.pack('!5H', 0x8180, 1, 1, 0, 0) + q +
                           struct.pack('!HHHIH', 0xc00c, 1, 1, 30, 4) + IP, self.client_address)


def query(port, name, blocked=False, *, servfail=False, timeout=0.5):
    packet = struct.pack('!6H', 0x1961, 0x0100, 1, 0, 0, 0) + question(name)
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.settimeout(timeout)
        s.connect((HOST, port))
        s.send(packet)
        reply = s.recv(4096)
    ident, flags, count, answers = struct.unpack_from('!4H', reply)
    require(ident == 0x1961 and flags & 0x8000 and count == 1 and
            reply[12:len(packet)] == packet[12:], 'invalid DNS reply')
    if servfail:
        require(flags & 15 == 2 and not answers, 'expected SERVFAIL')
    elif blocked:
        require(flags & 15 == 3 and not answers, 'expected NXDOMAIN')
    else:
        require(flags & 15 == 0 and answers == 1 and reply.endswith(IP), 'wrong A record')


def exercise(root, resolver, crash=False, expanded=False, *, program=None):
    program = program or root / 'AdGuardHome'
    config = root / 'config.yaml'
    with subprocess.Popen([program, '-w', root, '-c', config, '--no-check-update'],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as process:
        try:
            deadline = time.monotonic() + 8
            while True:
                require(process.poll() is None and time.monotonic() < deadline, 'startup failed')
                try:
                    query(PORT, GOOD)
                    break
                except OSError:
                    time.sleep(0.05)
            before = len(resolver.queries)
            query(PORT, AD, blocked=True)
            require(len(resolver.queries) == before, 'blocked query reached resolver')
            query(PORT, EXTRA, blocked=expanded)
            query(53, AD)
            status = Path(f'/proc/{process.pid}/status').read_text()
            count = config.read_text().count('||')
            require(count == (1024 if expanded else 1), 'wrong rule count')
            print('rules', count, 'config bytes', config.stat().st_size,
                  'VmHWM KiB', re.search(r'VmHWM:\s+(\d+)', status)[1])
            if crash:
                process.kill()
            else:
                process.terminate()
            require(process.wait(timeout=8) == (-9 if crash else 0), 'wrong shutdown status')
        finally:
            if process.poll() is None:
                process.kill()
    query(53, GOOD)
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        probe.bind((HOST, PORT))


def main():
    require(platform.machine() == 'aarch64' and os.geteuid() == 65534
            and Path('/.dockerenv').exists() and socket.if_nameindex() == [(1, 'lo')],
            'use check.sh with a private, offline ARM64 container')
    os.umask(0o077)
    with socketserver.UDPServer((HOST, 53), Resolver) as resolver:
        resolver.queries = []
        thread = threading.Thread(target=resolver.serve_forever, daemon=True)
        thread.start()
        try:
            query(53, AD)
            with tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                program = install(root)
                small = (AD + '\n').encode()
                apply_rules(program, small, sha(small))
                exercise(root, resolver, crash=True)
                config = root / 'config.yaml'
                old = config.read_bytes()
                large = small + b''.join(f'ad{i}.gs7.test\n'.encode() for i in range(1023))
                for data, expected in [(large[:-1], sha(large)), (b'*', sha(b'*'))]:
                    try:
                        apply_rules(program, data, expected)
                    except ValueError:
                        require(config.read_bytes() == old, 'rejected update changed config')
                    else:
                        raise RuntimeError('invalid update accepted')
                exercise(root, resolver)
                apply_rules(program, large, sha(large))
                exercise(root, resolver, expanded=True)
                apply_rules(program, small, sha(small))
                exercise(root, resolver)
            require(not root.exists(), 'removal failed')
            query(53, AD)
        finally:
            resolver.shutdown()
            thread.join(timeout=2)
    print('PASS ARM64 AdGuard Home 1.0.2: allow, block, port coexistence, forced exit, '
          'bad updates, restart, 1024 rules, rollback, stop, removal')


if __name__ == '__main__':
    main()
