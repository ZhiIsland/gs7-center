"""Check reviewed device downloads against the firmware pin and site."""
from hashlib import sha256
from html.parser import HTMLParser
from pathlib import Path
import re


ROOT = Path(__file__).resolve().parents[1]
DEVICE = 'plugins/memcheck.sh'


class Market(HTMLParser):
    def __init__(self):
        super().__init__()
        self.downloads = []
        self.device = False
        self.labels = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'section' and attrs.get('id') == 'device':
            self.device = True
        if tag == 'a' and 'href' in attrs:
            if self.device or 'download' in attrs or 'plugins/' in attrs['href']:
                self.downloads.append((self.device, attrs['href'], attrs.get('download')))

    def handle_endtag(self, tag):
        if tag == 'section':
            self.device = False

    def handle_data(self, data):
        if self.device:
            self.labels.append(data)


def check(root):
    docs = root / 'docs'
    package = docs / DEVICE
    assert not docs.is_symlink() and not (docs/'plugins').is_symlink()
    bundle = docs/'plugins/memcheck.gs7.json'
    update = docs/'plugins/memcheck-1.1.gs7.json'
    newer = docs/'plugins/memcheck-1.1.sh'
    files = {package, bundle, newer, update}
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

    page = (docs/'index.html').read_text(encoding='utf-8')
    assert re.findall(r'<code id="digest">([a-f0-9]{64})</code>', page) == [sha256(package.read_bytes()).hexdigest()]
    assert re.findall(r'<code id="bundleDigest">([a-f0-9]{64})</code>', page) == [sha256(bundle.read_bytes()).hexdigest()]
    assert re.findall(r'<code id="upgradeDigest">([a-f0-9]{64})</code>', page) == [sha256(update.read_bytes()).hexdigest()]
    site = Market()
    site.feed(page)
    site.close()
    assert site.downloads == [(True, 'plugins/'+bundle.name, bundle.name),(True, DEVICE, package.name),(True, 'plugins/'+update.name, update.name)], 'unexpected market download'
    label = ' '.join(' '.join(site.labels).split())
    assert re.search(r'内存诊断\s*v1\.0\b', label), 'wrong market version'
    assert re.findall(r'(\d+)\s*字节', label) == [str(f.stat().st_size) for f in (bundle,package,update)], 'wrong published byte count'
    center = (root/'src/center.js').read_text(encoding='utf-8')
    assert re.search(r'内存诊断\s*v1\.1\b', label)
    assert "const upgradeURL='https://zhiisland.github.io/gs7-center/plugins/"+update.name+"';" in center
    urls = re.findall(r"""\bconst\s+packageURL\s*=\s*['"]([^'"]+)['"]""", center)
    assert urls == ['https://zhiisland.github.io/gs7-center/' + DEVICE], 'wrong installer URL'


if __name__ == '__main__':
    check(ROOT)
    print('PASS memcheck 1.0/1.1 firmware pin, byte count, market metadata and download paths')
