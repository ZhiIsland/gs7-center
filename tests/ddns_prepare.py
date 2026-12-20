"""Offline failure tests. Pass the two local v6.18.2 files to test the real CLI."""
import argparse
import hashlib
import io
import os
from pathlib import Path
import stat
import subprocess
import sys
import tarfile
import tempfile
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from tools import ddns_prepare as prep
sys.path.pop(0)


def reject(fn, *args):
    try:
        fn(*args)
    except (ValueError, OSError, tarfile.TarError):
        return
    raise AssertionError(f'{fn.__name__} accepted invalid input')


def failures(root):
    archive = root / prep.ARCHIVE
    checks = root / 'checksums.txt'
    entry = f'{prep.ARCHIVE_SHA}  {prep.ARCHIVE}\n'
    checks.write_text(entry)
    os.mkfifo(archive)
    reject(prep.verify, archive, checks)
    archive.unlink()
    archive.write_bytes(b'x' * (prep.ARCHIVE_BYTES + 1))
    reject(prep.verify, archive, checks)
    archive.write_bytes(b'x' * prep.ARCHIVE_BYTES)
    reject(prep.verify, archive, checks)
    forged = hashlib.sha256(archive.read_bytes()).hexdigest()
    checks.write_text(entry.replace(prep.ARCHIVE_SHA, forged))
    reject(prep.verify, archive, checks)
    checks.write_text(entry)
    alias = root / 'alias'
    alias.symlink_to(checks)
    reject(prep.read_regular, alias, prep.CHECKSUM_LIMIT)
    link = root / 'link'
    link.symlink_to(root, target_is_directory=True)
    reject(prep.read_regular, link / checks.name, prep.CHECKSUM_LIMIT)
    checks.write_bytes(b' ' * (prep.CHECKSUM_LIMIT + 1))
    reject(prep.read_regular, checks, prep.CHECKSUM_LIMIT)

    # Exercise the inner tar policy independently of the outer pinned digest.
    for name, kind in [('../ddns-go', tarfile.REGTYPE), ('/ddns-go', tarfile.REGTYPE),
                       ('ddns-go', tarfile.SYMTYPE), ('ddns-go', tarfile.LNKTYPE),
                       ('ddns-go', tarfile.FIFOTYPE), ('ddns-go', tarfile.REGTYPE),
                       ('LICENSE', tarfile.REGTYPE)]:
        data = io.BytesIO()
        with tarfile.open(fileobj=data, mode='w') as package:
            member = tarfile.TarInfo(name)
            member.type = kind
            if name == 'LICENSE':
                member.size = prep.MEMBERS[name]
                for _ in range(2):
                    package.addfile(member, io.BytesIO(bytes(member.size)))
            else:
                package.addfile(member)
        try:
            prep.unpack(data.getvalue())
        except ValueError as exc:
            assert 'unsafe tar entry' in str(exc), exc
        else:
            raise AssertionError(name)

    snapshot = set(root.iterdir())
    output = root / 'new'
    for target in (alias, link / output.name, checks, root):
        reject(prep.publish, target, b'test')
    with patch.object(os, 'fsync', side_effect=OSError('simulated storage failure')):
        reject(prep.publish, output, b'test')
    assert set(root.iterdir()) == snapshot
    assert alias.is_symlink() and checks.stat().st_size == prep.CHECKSUM_LIMIT + 1
    print('PASS size, pins, paths, unsafe tar entries, collisions and failed write cleanup')


def real(root, archive, checks):
    output = root / 'prepared'
    command = [sys.executable, '-B', ROOT / 'tools/ddns_prepare.py', archive, checks, output]
    subprocess.run(command, check=True, timeout=10)
    meta = output.lstat()
    assert stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1
    assert not meta.st_mode & 0o177 and meta.st_size == prep.BINARY_BYTES
    assert hashlib.sha256(output.read_bytes()).hexdigest() == prep.BINARY_SHA
    again = subprocess.run(command, capture_output=True, timeout=10)
    assert again.returncode == 2
    assert output.stat().st_ino == meta.st_ino and set(root.iterdir()) == {output}
    assert hashlib.sha256(output.read_bytes()).hexdigest() == prep.BINARY_SHA
    alias = root / prep.ARCHIVE
    alias.symlink_to(archive.absolute())
    reject(prep.verify, alias, checks)
    copy = root / 'checksums.txt'
    entry = f'{prep.ARCHIVE_SHA}  {prep.ARCHIVE}\n'
    for text in (entry * 2, entry.replace(prep.ARCHIVE_SHA, '0' * 64), 'unrelated'):
        copy.write_text(text)
        reject(prep.verify, archive, copy)
    with patch.object(prep, 'BINARY_SHA', '0' * 64):
        reject(prep.verify, archive, checks)
    print('PASS actual release, non-executable output, no overwrite, duplicate checksums and binary pin')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path, nargs='?')
    parser.add_argument('checksums', type=Path, nargs='?')
    args = parser.parse_args()
    if bool(args.archive) != bool(args.checksums):
        parser.error('supply both the archive and checksums')
    with tempfile.TemporaryDirectory() as tmp:
        failures(Path(tmp).resolve())
    if args.archive:
        with tempfile.TemporaryDirectory() as tmp:
            real(Path(tmp).resolve(), args.archive, args.checksums)
    else:
        print('SKIP actual release (no input files supplied)')
