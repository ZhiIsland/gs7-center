"""Offline SmartDNS ARM64 candidate. Run only inside the supplied test container."""
import hashlib
import io
from pathlib import Path
import socket
import subprocess
import tarfile

VERSION = '1.2026.11.20-0147'
ARCHIVE_SIZE = 9216268
ARCHIVE_HASH = '29dcd8154ea8a21d33ae027bdbe4914dfda17114693fb99d7f686761c12e2bee'
ROOT = 'smartdns/usr/local/lib/smartdns/'
FILES = {
    'smartdns': (5714720, 'b8e77364b5048499eaba94a79f4c0c88b147165b6be2dd6eddb90bcef0fec61f'),
    'lib/libc.so': (937808, 'dba738c9938219a7e9a6887d8a9230ef6f48312c0f49bfd6a2b92a78f45a939e'),
    'lib/libgcc_s.so.1': (452640, '75888f6711761ffb9b365b99b71d081576f168262746f3b9224fae2e1a22e139'),
}
BIND = ('127.0.0.1', 15453)
UPSTREAM = ('127.0.0.1', 15454)


def unpack(archive, directory):
    with archive.open('rb') as stream:
        data = stream.read(ARCHIVE_SIZE + 1)
    if len(data) != ARCHIVE_SIZE or hashlib.sha256(data).hexdigest() != ARCHIVE_HASH:
        raise ValueError('SmartDNS 压缩包版本不符或内容已损坏')
    # The entire archive was pinned first. Never extract links, UI or install scripts.
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as package:
        for name, (size, checksum) in FILES.items():
            entry = package.getmember(ROOT + name)
            if not entry.isfile() or entry.size != size:
                raise ValueError(name)
            content = package.extractfile(entry).read()
            if hashlib.sha256(content).hexdigest() != checksum:
                raise ValueError(name)
            target = directory / Path(name).name
            with target.open('xb') as stream:
                stream.write(content)
            target.chmod(0o400 if name.endswith('.1') else 0o500)


def start(directory, *, work=None):
    directory = directory.absolute()
    work = work.absolute() if work else directory
    # Reject occupied service ports without stopping or modifying their owner.
    # A successful probe is not a readiness signal. The caller must still query both.
    for protocol in (socket.SOCK_DGRAM, socket.SOCK_STREAM):
        with socket.socket(type=protocol) as check:
            check.bind(BIND)
    config = work / 'smartdns.conf'
    config.write_text(f'''bind {BIND[0]}:{BIND[1]}
bind-tcp {BIND[0]}:{BIND[1]}
server {UPSTREAM[0]}:{UPSTREAM[1]}
cache-size 128
cache-persist no
prefetch-domain no
serve-expired no
dualstack-ip-selection no
speed-check-mode none
log-level off
audit-enable no
''', encoding='ascii')
    # Use the upstream musl loader explicitly. No absolute library links or system changes.
    return subprocess.Popen(
        [directory / 'libc.so', '--library-path', str(directory), directory / 'smartdns', '-f', '-p', '-', '-c', str(config)],
        env={'HOME': str(work)}, cwd=work, stdin=subprocess.DEVNULL)
