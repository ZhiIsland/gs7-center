"""Offline preparation of ddns-go v6.18.2 Linux ARM64. Never installs or executes it."""
import argparse
from contextlib import contextmanager
import gzip
import hashlib
import io
import os
from pathlib import Path
import re
import secrets
import stat
import sys
import tarfile
import zlib

# Reuse the same release pins and ELF validator as the isolated runtime tests.
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tests'))
from ddns_runtime import ARCHIVE, ARCHIVE_SHA, BINARY_SHA
from ddns_inspect import inspect_elf
sys.path.pop(0)

ARCHIVE_BYTES = 4_319_464
TAR_BYTES = 10_904_064
BINARY_BYTES = 10_879_138
CHECKSUM_LIMIT = 64 * 1024
MEMBERS = {'LICENSE': 1062, 'README.md': 11780, 'README_EN.md': 7305,
           'ddns-go': BINARY_BYTES}


@contextmanager
def parent(path):
    """Walk every component without following links, retaining the directory fd."""
    if not path.name or path.name == '..':
        raise ValueError('expected a file path')
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    fd = os.open(path.anchor or '.', flags)
    try:
        for part in path.parent.parts:
            if part == path.anchor:
                continue
            child = os.open(part, flags, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


def read_regular(path, limit):
    with parent(path) as directory:
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
        with os.fdopen(os.open(path.name, flags, dir_fd=directory), 'rb') as stream:
            meta = os.fstat(stream.fileno())
            if not stat.S_ISREG(meta.st_mode) or not 0 < meta.st_size <= limit:
                raise ValueError(f'expected a regular file of at most {limit} bytes')
            data = stream.read(limit + 1)
            if len(data) != meta.st_size:
                raise ValueError('input size changed')
            return data


def unpack(raw):
    remaining = MEMBERS.copy()
    binary = None
    with tarfile.open(fileobj=io.BytesIO(raw), mode='r:') as package:
        for member in package:
            if (not member.isreg() or member.issparse() or member.linkname
                    or remaining.pop(member.name, None) != member.size):
                raise ValueError('unexpected, duplicate or unsafe tar entry')
            if member.name == 'ddns-go':
                with package.extractfile(member) as stream:
                    binary = stream.read(BINARY_BYTES + 1)
    if remaining or binary is None:
        raise ValueError('incomplete release')
    if len(binary) != BINARY_BYTES or hashlib.sha256(binary).hexdigest() != BINARY_SHA:
        raise ValueError('unexpected binary size or SHA-256')
    inspect_elf(binary)
    return binary


def verify(archive, checksums):
    if archive.name != ARCHIVE:
        raise ValueError(f'expected {ARCHIVE}')
    lines = read_regular(checksums, CHECKSUM_LIMIT).decode('utf-8').splitlines()
    entries = [line for line in lines if line.endswith(ARCHIVE)]
    if len(entries) != 1 or not re.fullmatch(
            ARCHIVE_SHA + r'[ \t]+\*?' + re.escape(ARCHIVE), entries[0]):
        raise ValueError('expected exactly one pinned checksum')
    data = read_regular(archive, ARCHIVE_BYTES)
    if len(data) != ARCHIVE_BYTES or hashlib.sha256(data).hexdigest() != ARCHIVE_SHA:
        raise ValueError('unexpected archive size or SHA-256')
    with gzip.GzipFile(fileobj=io.BytesIO(data)) as stream:
        raw = stream.read(TAR_BYTES + 1)
    if len(raw) != TAR_BYTES:
        raise ValueError('unexpected tar size')
    return unpack(raw)


def publish(output, binary):
    # A hard link publishes the complete file atomically without replacing
    # an existing entry. Never derive an output path from an archive member.
    with parent(output) as directory:
        stage = '.ddns-' + secrets.token_hex(16)
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        fd = os.open(stage, flags, 0o600, dir_fd=directory)
        try:
            with os.fdopen(fd, 'wb') as stream:
                if stream.write(binary) != len(binary):
                    raise OSError('short write')
                stream.flush()
                os.fsync(stream.fileno())
            os.link(stage, output.name, src_dir_fd=directory, dst_dir_fd=directory,
                    follow_symlinks=False)
        finally:
            os.unlink(stage, dir_fd=directory)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path, help=ARCHIVE)
    parser.add_argument('checksums', type=Path, help='release checksums.txt')
    parser.add_argument('output', type=Path, help='new non-executable file in an existing local directory')
    args = parser.parse_args()
    try:
        publish(args.output, verify(args.archive, args.checksums))
    except (OSError, ValueError, EOFError, tarfile.TarError, zlib.error) as exc:
        parser.error(str(exc))
    print(f'Prepared {BINARY_BYTES} bytes, SHA-256 {BINARY_SHA}. Not installed or run.')
