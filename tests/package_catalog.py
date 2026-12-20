"""Check reviewed device downloads against the firmware pin and site."""
from hashlib import sha256
import gzip
import sys
from pathlib import Path
import re


ROOT = Path(__file__).resolve().parents[1]
DEVICE = 'plugins/memcheck.sh'


sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT/'tools'))
import plugin_sdk as sdk


def check(root):
    docs = root / 'docs'
    terms = (docs/'GS7-LICENSE.txt').read_text()
    assert terms.endswith((root/'LICENSE').read_text() + '\n' + (root/'NOTICE.md').read_text())
    assert 'https://github.com/ZhiIsland/gs7-center/tree/70786f5f4c16000b5bf5fb836cf3304894a03610' in terms
    package = docs / DEVICE
    assert not docs.is_symlink() and not (docs/'plugins').is_symlink()
    bundle = docs/'plugins/memcheck.gs7.json'
    update = docs/'plugins/memcheck-1.1.gs7.json'
    newer = docs/'plugins/memcheck-1.1.sh'
    archives = {v: docs/'plugins'/f'memcheck-{v}.tar.gz' for v in ('1.0', '1.1')}
    uptime = {v: docs/'plugins'/f'uptime-{v}.tar.gz' for v in ('1.0', '1.1')}
    files = {package, bundle, newer, update, *archives.values(), *uptime.values()}
    assert all(f.is_file() and not f.is_symlink() for f in files)
    assert set((docs/'plugins').iterdir()) == files, 'unexpected device package'
    assert not package.is_symlink() and package.is_file(), 'expected a regular package'
    assert set(docs.rglob('*.sh')) == {package, newer}, 'script outside device directory'

    header = (root/'src/package.h').read_text(encoding='utf-8')
    for source, version, suffix in [(package,b'1.0',''), (newer,b'1.1','11')]:
        data = source.read_bytes()
        assert 0 < len(data) <= 4096 and data.isascii() and b'\r' not in data
        assert data.startswith(b'#!/bin/sh\n# GS7 Center memcheck '+version+b'.'), 'wrong package version'
        sizes = re.findall(r'^#define\s+GS_BYTES'+suffix+r'\s+(\d+)\s*$', header, re.M)
        assert sizes == [str(len(data))], 'GS_BYTES differs from download size'
        pins = re.findall(r'\bpin'+suffix+r'\[32\]\s*=\s*\{([^}]+)\}', header)
        assert len(pins) == 1, 'expected one digest per version'
        octets = pins[0].strip().rstrip(',').split(',')
        assert len(octets) == 32 and all(re.fullmatch(r'0x[\da-fA-F]{2}', b.strip()) for b in octets)
        assert bytes(int(b, 16) for b in octets) == sha256(data).digest(), 'firmware SHA-256 mismatch'

        # Browser links and labels are rendered dynamically and checked by pages.cjs.
        release = version.decode()
        legacy = bundle if source == package else update
        assert legacy.read_bytes() == sdk.pack(data, version=release)
        packed = archives[release].read_bytes()
        assert sdk.verify(packed) == sdk.verify(legacy.read_bytes())
        assert gzip.decompress(packed) == sdk.device_tar(data, 'memcheck', release)

    for version, body in [('1.0', sdk.UPTIME_V1), ('1.1', sdk.UPTIME_V11)]:
        raw = uptime[version].read_bytes()
        meta, payload = sdk.verified_files_v2(raw)
        assert (meta['id'], meta['version']) == ('uptime', version)
        assert payload == {'uptime.sh': (0o600, body)}
        assert gzip.decompress(raw) == gzip.decompress(sdk.pack_v2(body, 'uptime', version))

    center = (root/'src/center.js').read_text(encoding='utf-8')
    assert "const upgradeURL='https://zhiisland.github.io/gs7-center/plugins/"+archives['1.1'].name+"';" in center
    urls = re.findall(r"""\bconst\s+packageURL\s*=\s*['"]([^'"]+)['"]""", center)
    assert urls == ['https://zhiisland.github.io/gs7-center/plugins/' + archives['1.0'].name], 'wrong installer URL'


if __name__ == '__main__':
    check(ROOT)
    print('PASS memcheck 1.0/1.1 firmware pin, canonical JSON and USTAR, installer paths, uptime 1.0/1.1 SDK packages')
