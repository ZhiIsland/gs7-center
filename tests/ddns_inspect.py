"""Offline inspection of jeessy2/ddns-go. Supply checksums.txt from the same trusted release."""
import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import struct
import tarfile
import zlib


def verify(archive, checksums):
    if not re.fullmatch(r'ddns-go_[0-9A-Za-z.+-]+_linux_arm64\.tar\.gz', archive.name):
        raise ValueError('expected official ddns-go Linux arm64 filename')
    pattern = r'([0-9a-fA-F]{64})[ \t]+\*?' + re.escape(archive.name)
    matches = re.findall('^' + pattern + '$', checksums.read_text('utf-8'), re.MULTILINE)
    if len(matches) != 1:
        raise ValueError('expected exactly one matching checksum')
    with archive.open('rb') as source:
        data = source.read((32 << 20) + 1)
    if len(data) > 32 << 20:
        raise ValueError('compressed package exceeds 32 MiB')
    digest = hashlib.sha256(data).hexdigest()
    if matches[0].lower() != digest:
        raise ValueError('SHA256 mismatch')
    return data, digest


def inspect_elf(data):
    if len(data) < 64 or data[:7] != b'\x7fELF\x02\x01\x01':
        raise ValueError('expected little-endian ELF64')
    kind, machine, version, _, phoff = struct.unpack_from('<HHIQQ', data, 16)
    if machine != 183 or kind not in (2, 3) or version != 1:
        raise ValueError('expected AArch64 executable')
    header, stride, count = struct.unpack_from('<HHH', data, 52)
    if (header != 64 or stride != 56 or phoff < header or not 0 < count < 65535
            or phoff + count * stride > len(data)):
        raise ValueError('invalid ELF program headers')
    types, interp = set(), None
    for index in range(count):
        ptype, _, offset, _, _, size = struct.unpack_from('<IIQQQQ', data, phoff + index * stride)
        types.add(ptype)
        if size and offset + size > len(data):
            raise ValueError('invalid ELF segment bounds')
        if ptype == 3:  # PT_INTERP
            path = data[offset:offset + size]
            if interp is not None or not re.fullmatch(rb'/[ -~]+\x00', path):
                raise ValueError('invalid ELF interpreter')
            interp = path[:-1].decode('ascii')
    if 1 not in types:
        raise ValueError('missing ELF load segment')
    return {'machine': 'AArch64', 'elf_class': 64, 'PT_INTERP': interp,
            'requires_interpreter': interp is not None, 'PT_DYNAMIC': 2 in types}


def inspect(archive, checksums):
    data, digest = verify(archive, checksums)
    with gzip.GzipFile(fileobj=io.BytesIO(data)) as stream:
        raw = stream.read((96 << 20) + 1)
    if len(raw) > 96 << 20:
        raise ValueError('decompressed package exceeds 96 MiB')
    seen, total, elf = set(), 0, None
    with tarfile.open(fileobj=io.BytesIO(raw), mode='r:') as package:
        for member in package:
            name = member.name
            if (not re.fullmatch(r'[A-Za-z0-9_.+-]+(?:/[A-Za-z0-9_.+-]+)*', name)
                    or set(name.split('/')) & {'..', '.'} or name in seen
                    or not (member.isdir() or member.isreg()) or member.issparse()):
                raise ValueError('unsafe or duplicate tar entry')
            seen.add(name)
            if member.isdir():
                continue
            total += member.size
            if name == 'ddns-go':
                with package.extractfile(member) as executable:
                    elf = inspect_elf(executable.read())
                elf['binary_bytes'] = member.size
    if elf is None:
        raise ValueError('missing ddns-go executable')
    return {'archive': archive.name, 'sha256': digest, 'compressed_bytes': len(data),
            'tar_bytes': len(raw), 'unpacked_file_bytes': total, **elf}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('checksums', type=Path)
    args = parser.parse_args()
    try:
        print(json.dumps(inspect(args.archive, args.checksums), indent=2))
    except (OSError, EOFError, ValueError, tarfile.TarError, zlib.error, struct.error) as error:
        parser.error(str(error))
