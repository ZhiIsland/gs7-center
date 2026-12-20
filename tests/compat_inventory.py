"""Read pinned upstream files as bytes only. Never invoke upstream programs."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import struct
import subprocess

REVISION = 'a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6'
PACKAGES = ('swap', 'usb2jffs')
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--github', action='store_true', help='read pinned tree and blobs using gh')
    mode.add_argument('--source', type=Path, help='offline local rogsoft root, requires --tree')
    parser.add_argument('--tree', type=Path, help='cached recursive GitHub tree JSON')
    args = parser.parse_args()
    if args.source and not args.tree:
        parser.error('--source requires --tree')
    tree = args.tree.read_bytes() if args.tree else github('trees/' + REVISION + '?recursive=1')
    records = inventory(json.loads(tree))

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
