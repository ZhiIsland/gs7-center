"""Check the only reviewed device download against the firmware pin and site."""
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
    assert bundle.is_file() and not bundle.is_symlink()
    assert set((docs/'plugins').iterdir()) == {package, bundle}, 'unexpected device package'
    assert not package.is_symlink() and package.is_file(), 'expected a regular package'
    assert set(docs.rglob('*.sh')) == {package}, 'script outside device directory'

    data = package.read_bytes()
    assert 0 < len(data) <= 4096 and data.isascii() and b'\r' not in data
    assert data.startswith(b'#!/bin/sh\n# GS7 Center memcheck 1.0.'), 'wrong package version'
    header = (root/'src/package.h').read_text(encoding='utf-8')
    sizes = re.findall(r'^#define\s+GS_BYTES\s+(\d+)\s*$', header, re.M)
    assert sizes == [str(len(data))], 'GS_BYTES differs from download size'
    pins = re.findall(r'\bpin\[32\]\s*=\s*\{([^}]+)\}', header)
    assert len(pins) == 1, 'expected exactly one firmware digest'
    octets = pins[0].strip().rstrip(',').split(',')
    assert len(octets) == 32 and all(re.fullmatch(r'0x[\da-fA-F]{2}', b.strip()) for b in octets)
    assert bytes(int(b, 16) for b in octets) == sha256(data).digest(), 'firmware SHA-256 mismatch'

    page = (docs/'index.html').read_text(encoding='utf-8')
    assert re.findall(r'<code id="digest">([a-f0-9]{64})</code>', page) == [sha256(data).hexdigest()]
    assert re.findall(r'<code id="bundleDigest">([a-f0-9]{64})</code>', page) == [sha256(bundle.read_bytes()).hexdigest()]
    site = Market()
    site.feed(page)
    site.close()
    assert site.downloads == [(True, 'plugins/'+bundle.name, bundle.name),(True, DEVICE, package.name)], 'unexpected market download'
    label = ' '.join(' '.join(site.labels).split())
    assert re.search(r'内存诊断\s*v1\.0\b', label), 'wrong market version'
    assert re.findall(r'(\d+)\s*字节', label) == sizes + [str(bundle.stat().st_size)], 'wrong published byte count'
    center = (root/'src/center.js').read_text(encoding='utf-8')
    urls = re.findall(r"""\bconst\s+packageURL\s*=\s*['"]([^'"]+)['"]""", center)
    assert urls == ['https://zhiisland.github.io/gs7-center/' + DEVICE], 'wrong installer URL'


if __name__ == '__main__':
    check(ROOT)
    print('PASS memcheck 1.0 firmware pin, byte count, market metadata and download paths')
