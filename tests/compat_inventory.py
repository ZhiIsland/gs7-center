"""Read pinned upstream files as bytes only. Never invoke upstream programs."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
from pathlib import Path
import struct
import subprocess
import tarfile

REVISION = 'a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6'
PACKAGES = ('swap', 'usb2jffs')
# Immutable package paths observed at the GS7 endpoint. Never follow URLs supplied by the catalog.
MTK_ROOT = 'https://asusgo.koolcenter.com/mtksoft/'
MTK_RELEASES = {
    'swap': ('3.1', 'f66f73bb7dd87689ee5850aa4c68c5e8', 35580,
             '62f810c06e96ce7bc653a38d279d9fcf83350f615782cda9cd0e74e16540e54d'),
    'usb2jffs': ('2.2.1', 'bfb3fb2716d591691f5bffa1e0a1af40', 3200132,
                 'dd6ca211b58c48ba7583c21df3542b3c48f3db6fd94a598c0eb3ff843349cbe3'),
}
# SHA-256 of sorted (path, Git blob ID, byte length) records, both directories.
INVENTORY = 'f6daab92e949c1fd39bb0c151383b3b55431aad7843493466af7d098eb0b1e20'
REFERENCES = ('/koolshare/scripts/base.sh', '/usr/bin/skipd', 'dbus ', '/_api',
              'http_response', 'nvram ', 'mkswap ', 'swapon ', 'swapoff ',
              'mkfs.ext3', '/cifs2', 'mount -t ubifs', 'mount -o bind', 'mount -o rbind')


def github(endpoint):
    return subprocess.check_output(
        ['gh', 'api', '--hostname', 'github.com', '-H', 'Accept: application/vnd.github.raw+json',
         'repos/koolshare/rogsoft/git/' + endpoint], timeout=45)


def inventory(tree):
    if tree.get('sha') != REVISION or tree.get('truncated') is not False:
        raise ValueError('expected complete pinned GitHub tree')
    records = sorted((f['path'], f['sha'], f['size']) for f in tree['tree']
                     if f['type'] == 'blob' and f['path'].split('/')[0] in PACKAGES)
    canonical = json.dumps(records, separators=(',', ':')).encode()
    if hashlib.sha256(canonical).hexdigest() != INVENTORY:
        raise ValueError('package inventory does not match pinned records')
    return records


def inspect_package(name, files):
    prefix = name + '/' + name + '/'
    config = json.loads(files[name + '/config.json.js'])
    version, checksum = files[name + '/version'].decode().splitlines()
    if (config['version'] != version or config['md5'] != checksum or
            files[prefix + 'version'].decode().strip() != version):
        raise ValueError('inconsistent upstream version records')
    print(name, version, 'target=' + files[prefix + '.valid'].decode().strip(),
          'upstream_md5_label=' + checksum)
    binary_count = 0
    for path, data in files.items():
        if not path.startswith(prefix):
            continue
        if data.startswith(b'\x7fELF'):
            # The only binary in these pinned inputs is ELF32 little endian.
            if data[4:6] != b'\x01\x01' or struct.unpack_from('<H', data, 18)[0] != 40:
                raise ValueError('unreviewed ABI')
            offset = struct.unpack_from('<I', data, 28)[0]
            stride, count = struct.unpack_from('<HH', data, 42)
            types = [struct.unpack_from('<I', data, offset + i * stride)[0] for i in range(count)]
            print(path, 'ELF32 ARM LE', 'PT_INTERP=' + str(3 in types),
                  'PT_DYNAMIC=' + str(2 in types), 'UPX_marker=' + str(b'UPX!' in data),
                  'sha256=' + hashlib.sha256(data).hexdigest())
            binary_count += 1
        elif path.endswith(('.sh', '.asp')):
            lines = data.decode().splitlines()
            hits = []
            for term in REFERENCES:
                for number, line in enumerate(lines, 1):
                    if not line.lstrip().startswith('#') and term in line:
                        hits.append(f'{term.strip()}@{number}')
                        break
            if hits:
                print(path, ', '.join(hits))
    print(name, 'ELF files:', binary_count)


def mtk_read(directory, relative, limit):
    if directory:
        path = directory / relative
        if (path.resolve() != directory.resolve() / relative or not path.is_file()
                or path.stat().st_size > limit):
            raise ValueError('expected a bounded regular file: ' + relative)
        return path.read_bytes()
    # No curl config, remote scripts, cookies, external redirects or filenames.
    return subprocess.check_output(
        ['curl', '--disable', '--proto', '=https', '-fsS', '--max-time', '30',
         '--max-filesize', str(limit), MTK_ROOT + relative], timeout=35)


def mtk_package(name, blob, records):
    version, _, size, sha256 = MTK_RELEASES[name]
    if len(blob) != size or hashlib.sha256(blob).hexdigest() != sha256:
        raise ValueError('unreviewed MTK archive: ' + name)
    expected = {path[len(name)+1:]: (oid, length) for path, oid, length in records
                if path.startswith(name + '/' + name + '/')}
    files = {}
    with tarfile.open(fileobj=io.BytesIO(blob), mode='r:gz') as archive:
        for entry in archive:
            if entry.isdir():
                continue
            if (not entry.isreg() or entry.name not in expected or entry.name in files
                    or entry.size != expected[entry.name][1]):
                raise ValueError('unexpected archive member')
            data = archive.extractfile(entry).read()
            # The MTK packages replace the platform marker only.
            if entry.name == name + '/.valid':
                if data != b'mtk\n':
                    raise ValueError('missing MTK marker')
                compare = b'hnd\n'
            else:
                compare = data
            if hashlib.sha1(b'blob %d\0' % len(compare) + compare).hexdigest() != expected[entry.name][0]:
                raise ValueError('unreviewed source difference: ' + entry.name)
            files[entry.name] = data
    if files.keys() != expected.keys() or files[name + '/version'].strip() != version.encode():
        raise ValueError('missing file or mismatched version')
    binaries = [p for p, data in files.items() if data.startswith(b'\x7fELF')]
    if binaries != ([] if name == 'swap' else ['usb2jffs/bin/ws']):
        raise ValueError('unexpected ELF inventory')
    print(name, version, 'MTK archive SHA-256', sha256, 'regular files', len(files),
          'only .valid differs from pinned HND blobs, ELF files:', binaries)


def check_mtk(directory, records):
    catalog = mtk_read(directory, 'softcenter/app.json.js', 512 * 1024)
    index = json.loads(catalog)
    print('mtksoft catalog SHA-256', hashlib.sha256(catalog).hexdigest())
    for name, (version, md5_label, size, _) in MTK_RELEASES.items():
        entries = [x for x in index['apps'] if x['name'] == name]
        if len(entries) != 1 or any(entries[0].get(k) != v for k, v in (
                ('module', name), ('version', version), ('md5', md5_label),
                ('tar_url', f'{name}/{name}.tar.gz'))):
            raise ValueError('changed catalog entry: ' + name)
        relative = f'{name}/{name}-{md5_label[:12]}.ver.tar.gz'
        mtk_package(name, mtk_read(directory, relative, size), records)
    policy = json.loads((Path(__file__).resolve().parents[1] / 'docs/compatibility.json').read_bytes())
    if set(PACKAGES) & policy['listed'].keys():
        raise ValueError('an unaudited third-party package is listed on the GS7 market')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--github', action='store_true', help='read pinned tree and blobs using gh')
    mode.add_argument('--source', type=Path, help='offline local rogsoft root, requires --tree')
    mode.add_argument('--mtk', action='store_true', help='read fixed MTK packages and compare with GitHub')
    mode.add_argument('--mtk-dir', type=Path, help='offline MTK directory with catalog and packages, requires --tree')
    parser.add_argument('--tree', type=Path, help='cached recursive GitHub tree JSON')
    args = parser.parse_args()
    if (args.source or args.mtk_dir) and not args.tree:
        parser.error('offline mode requires --tree')
    tree = args.tree.read_bytes() if args.tree else github('trees/' + REVISION + '?recursive=1')
    records = inventory(json.loads(tree))
    if args.mtk or args.mtk_dir:
        return check_mtk(args.mtk_dir, records)

    def read(record):
        path, oid, length = record
        if args.source:
            target = args.source / path
            if target.resolve() != args.source.resolve() / path or not target.is_file():
                raise ValueError('not an ordinary pinned source file: ' + path)
            data = target.read_bytes()
        else:
            data = github('blobs/' + oid)
        if len(data) != length or hashlib.sha1(b'blob %d\0' % length + data).hexdigest() != oid:
            raise ValueError('wrong upstream file: ' + path)
        return path, data

    with ThreadPoolExecutor(max_workers=4) as pool:
        files = dict(pool.map(read, records))
    print('rogsoft', REVISION, 'verified Git blobs:', len(files))
    for name in PACKAGES:
        inspect_package(name, files)


if __name__ == '__main__':
    main()
