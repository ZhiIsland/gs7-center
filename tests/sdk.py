"""Check the SDK wire format, firmware pin, input bounds and offline CLI."""
import gzip
import hashlib
import io
import tarfile
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[1]
TOOL = ROOT/'tools/plugin_sdk.py'
SCRIPT = ROOT/'docs/plugins/memcheck.sh'
sys.dont_write_bytecode = True
sys.path.insert(0, str(TOOL.parent))
import plugin_sdk as sdk


def reject(fn, value):
    try:
        fn(value)
    except ValueError:
        return
    raise AssertionError(f'{fn.__name__} accepted an invalid input')


def wire(data):
    return json.dumps(data, ensure_ascii=False, separators=(',', ':')).encode() + b'\n'


def cli(*args, ok=True):
    run = subprocess.run([sys.executable, str(TOOL), *args], capture_output=True, timeout=5)
    if ok:
        assert run.returncode == 0, run.stderr
        return json.loads(run.stdout)
    assert run.returncode == 2 and not run.stdout, run


script = SCRIPT.read_bytes()
raw = sdk.pack(script)
meta = sdk.verify(raw)
header = (ROOT/'src/package.h').read_text()
pin = re.search(r'pin\[32\]\s*=\s*\{([^}]+)\}', header).group(1)
assert meta['sha256'] == bytes(int(v, 16) for v in pin.split(',')).hex()
assert meta['size'] == int(re.search(r'#define GS_BYTES (\d+)', header).group(1))
assert list(meta) == ['schema', 'id', 'name', 'version', 'model', 'arch',
                      'firmware', 'kind', 'size', 'sha256']
assert raw == wire({'manifest': meta, 'script': script.decode()})
assert len(raw) <= 4096

for field, wrong in [
    ('schema', True), ('schema', 1.0), ('schema', 2), ('id', '../memcheck'),
    ('id', '/etc/passwd'), ('id', ['memcheck']), ('model', 'GS7_Air'),
    ('arch', 'armv7'), ('firmware', 'other'), ('kind', 'service'),
    ('name', '冒名'), ('version', '1.1'), ('size', 635), ('sha256', '0'*64),
    ('entry', 'memcheck.sh'), ('path', '../../file'), ('url', 'https://example.invalid/'),
]:
    reject(sdk.verify, wire({'manifest': {**meta, field: wrong}, 'script': script.decode()}))

for bad in [
    raw.replace(b'{"manifest":', b'{"manifest":{},"manifest":'),
    raw.replace(b'"id":', b'"id":"memcheck","id":'),
    raw.replace(b'"script":', b'"script":"wrong","script":'),
    raw.replace(b'"script":', b'"path":"../bad","script":'),
    raw.replace(b'awk', b'xxx'), raw[:-1], raw + b'\n', raw + b'\x00',
    b'\xef\xbb\xbf' + raw, raw.replace(b'awk', b'\xff'), b'{}', b'null',
    b'[' * 3000 + b']' * 3000, raw.ljust(4097), b'',
]:
    reject(sdk.verify, bad)

for bad in [b'', b'x' * 4097, script[:-1], script.replace(b'awk', b'xxx'),
            script.replace(b'\n', b'\r\n')]:
    reject(sdk.pack, bad)
    # A new but internally consistent hash never grants approval.
    altered = {**meta, 'size': len(bad), 'sha256': hashlib.sha256(bad).hexdigest()}
    reject(sdk.verify, wire({'manifest': altered, 'script': bad.decode()}))

with tempfile.TemporaryDirectory() as folder:
    root = Path(folder)
    package = root/'memcheck.gs7.json'
    assert cli('pack', SCRIPT, package) == cli('verify', package) == meta
    assert package.read_bytes() == raw
    package.write_bytes(b'keep')
    cli('pack', SCRIPT, package, ok=False)
    assert package.read_bytes() == b'keep'
    cli('verify', package, ok=False)
    package.write_bytes(b'x'*4097)
    cli('verify', package, ok=False)
    link = root/'link'
    link.symlink_to(SCRIPT)
    cli('pack', link, root/'denied', ok=False)
    assert not (root/'denied').exists()
print('PASS SDK v1 canonical package, firmware pin, CLI, metadata and tamper rejection')


# Version 1.1 is selected explicitly. The default packer stays on 1.0.
upgrade_path = SCRIPT.with_name('memcheck-1.1.sh')
upgrade_script = upgrade_path.read_bytes()
upgrade_raw = sdk.pack(upgrade_script, version='1.1')
upgrade_meta = sdk.verify(upgrade_raw)
assert upgrade_meta['version'] == '1.1' and meta['version'] == '1.0'
pin11 = re.search(r'pin11\[32\]\s*=\s*\{([^}]+)\}', header).group(1)
assert upgrade_meta['sha256'] == bytes(int(v, 16) for v in pin11.split(',')).hex()
assert upgrade_meta['size'] == int(re.search(r'#define GS_BYTES11 (\d+)', header).group(1))
assert upgrade_raw == upgrade_path.with_suffix('.gs7.json').read_bytes()
assert upgrade_raw == wire({'manifest': upgrade_meta, 'script': upgrade_script.decode()})
with tempfile.TemporaryDirectory() as folder:
    root = Path(folder)
    package = root/'upgrade.gs7.json'
    assert cli('pack', upgrade_path, package, '--version', '1.1') == upgrade_meta
    assert cli('verify', package) == upgrade_meta and package.read_bytes() == upgrade_raw
    for source, options in [(SCRIPT, ['--version', '1.1']), (upgrade_path, []),
                            (upgrade_path, ['--version', '1.2'])]:
        cli('pack', source, root/'denied', *options, ok=False)
        assert not (root/'denied').exists()
    for manifest, body in [(meta, upgrade_script), (upgrade_meta, script),
                           (upgrade_meta, upgrade_script.replace(b'awk', b'xxx'))]:
        mixed = wire({'manifest': manifest, 'script': body.decode()})
        reject(sdk.verify, mixed)
        package.write_bytes(mixed)
        cli('verify', package, ok=False)


def sample(reviewed, fixture, expected=None):
    # Execute only the pinned awk expression, with stdin instead of /proc/meminfo.
    # No shell invocation, local device reads, or untrusted packages.
    prefix, marker, rest = reviewed.partition(b"exec awk '")
    source, suffix, trailing = rest.partition(b"' /proc/meminfo\n")
    assert prefix and marker and suffix and not trailing
    result = subprocess.run(['/usr/bin/awk', source.decode('ascii')], input=fixture,
                            env={'LC_ALL': 'C'}, timeout=3, capture_output=True)
    assert not result.stderr, result.stderr
    if expected is None:
        assert result.returncode == 1 and not result.stdout, result
    else:
        assert result.returncode == 0 and result.stdout == expected, result


memory = b'MemTotal: 1024 kB\nMemAvailable: 700 kB\n'
swap = b'SwapTotal: 500 kB\nSwapFree: 400 kB\n'
for reviewed in (script, upgrade_script):
    sample(reviewed, memory + swap, b'1024 700 500 400\n')
    for invalid in (memory + b'SwapTotal: 500 kB\n', memory + b'SwapFree: 400 kB\n',
                    memory + swap + swap, memory + swap.replace(b'400', b'501'),
                    memory.replace(b'700', b'1025') + swap, memory.replace(b'kB', b'MB') + swap,
                    memory.replace(b'700', b'bad') + swap, memory.splitlines(True)[0] + swap):
        sample(reviewed, invalid)
sample(script, memory)
sample(upgrade_script, memory, b'1024 700 0 0\n')
print('PASS SDK 1.1 CLI and pin, mixed-package rejection, both versions on stdin fixtures')


def check_archive(raw, members):
    assert raw[:8] == bytes.fromhex('1f8b080000000000')
    data = gzip.decompress(raw)
    assert len(data) == 10240
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:') as package:
        assert package.getnames() == list(members)
        for item in package:
            assert item.type == tarfile.REGTYPE and item.mode == 0o644
            assert item.uid == item.gid == item.mtime == 0
            assert not item.uname and not item.gname and not item.pax_headers
            assert data[item.offset+257:item.offset+265] == b'ustar\x0000'
            assert package.extractfile(item).read() == members[item.name]
    return data


with tempfile.TemporaryDirectory() as folder:
    root = Path(folder)
    for source, manifest in [(SCRIPT, meta), (upgrade_path, upgrade_meta)]:
        version = manifest['version']
        package = root/f'memcheck-{version}.tar.gz'
        assert cli('pack', source, package, '--version', version) == manifest
        assert cli('verify', package) == manifest
        packed = package.read_bytes()
        assert packed == sdk.pack_tar(source.read_bytes(), version=version)
        data = check_archive(packed, {'manifest.json': wire(manifest),
                                      'memcheck.sh': source.read_bytes()})
        for bad in [packed[:-1], packed + b'\x00', packed + packed, packed.ljust(4097),
                    packed[:4] + b'1234' + packed[8:], sdk.compress(data + b'\x00'),
                    sdk.compress(data.replace(b'awk', b'xxx')),
                    sdk.compress(data.replace(b'manifest.json', b'../unsafe.txt')),
                    sdk.compress(data[:1024] * 2 + data[2048:]),
                    sdk.compress(data[:-1] + b'x'), sdk.compress(bytes(1024 * 1024))]:
            reject(sdk.verify, bad)
    panel = ROOT/'docs/panels/cpu-pulse.json'
    output = root/'panel.tar.gz'
    assert cli('pack-panel', panel, output) == json.loads(panel.read_bytes())
    check_archive(output.read_bytes(), {'panel.json': panel.read_bytes()})
    reject(sdk.verify, output.read_bytes())
    for bad in [raw, b'{}', b'x' * 4097, panel.read_bytes().replace(b'cpu-pulse', b'memcheck')]:
        reject(sdk.pack_panel, bad)
print('PASS deterministic USTAR, CLI, panel isolation, bounded gzip and tamper rejection')
