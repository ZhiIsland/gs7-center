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
    run = subprocess.run([sys.executable, str(TOOL), *args], capture_output=True, timeout=25)
    if ok:
        assert run.returncode == 0, run.stderr
        return json.loads(run.stdout)
    assert run.returncode == 2 and not run.stdout, run


script = SCRIPT.read_bytes()
raw = sdk.pack(script)
meta = sdk.verify(raw)
header = (ROOT/'src/package.h').read_text()
pin = re.search(r'\bpin\[32\]\s*=\s*\{([^}]+)\}', header).group(1)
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
pin11 = re.search(r'\bpin11\[32\]\s*=\s*\{([^}]+)\}', header).group(1)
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


def sample(reviewed, fixture, expected=None, source_file=b'/proc/meminfo'):
    # Execute only the pinned awk expression, with stdin instead of a procfs read.
    # No shell invocation, local device reads, or untrusted packages.
    prefix, marker, rest = reviewed.partition(b"exec awk '")
    source, suffix, trailing = rest.partition(b"' " + source_file + b"\n")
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


# v2 stays separate from the browser, marketplace and device installers.
def check_v2_archive(raw, manifest, payload):
    with tarfile.open(fileobj=io.BytesIO(raw), mode='r:gz') as tar:
        assert tar.getnames() == ['manifest.json', 'payload']
        for member in tar:
            assert member.type == tarfile.REGTYPE and member.mode == 0o644
            assert member.uid == member.gid == member.mtime == 0
        assert tar.extractfile('manifest.json').read() == wire(manifest)
        assert tar.extractfile('payload').read() == payload
    assert sdk.verify_v2(raw) == manifest
    if 'files' not in manifest:
        assert sdk.verified_files_v2(raw) == (manifest, {
            manifest['destination']: (int(manifest['mode'], 8), payload)})
    reject(sdk.verify, raw)


installer = (ROOT/'src/ddns_files.h').read_text()
ddns_spec = (ROOT/'src/ddns_spec.h').read_text()
ddns_service = (ROOT/'src/ddns_service.h').read_text()
digest_bytes = re.search(r'expected\[32\]\s*=\s*\{([^}]+)\}', installer).group(1)
ddns = sdk.verify_manifest_v2(sdk.V2_MANIFESTS['ddns-go', '6.18.2'])
assert ddns['sha256'] == bytes(int(v, 16) for v in digest_bytes.split(',')).hex()
assert ddns['size'] == int(re.search(r'#define GS_DDNS_BYTES (\d+)', ddns_spec).group(1))
assert ddns['uid'] == ddns['gid'] == int(re.search(r'#define SERVICE_UID (\d+)', ddns_service).group(1))
assert ddns['permissions'] == ['ddns.config.read', 'public-ipv4.read', 'dns-a.update']
assert ddns['kind'] == 'service' and ddns['destination'] == 'ddns-go/client' and ddns['mode'] == '0500'
assert set(sdk.V2_MANIFESTS) == {('memcheck', '1.0'), ('memcheck', '1.1'),
                                 ('uptime', '1.0'), ('uptime', '1.1'), ('ddns-go', '6.18.2'),
                                 ('smartdns', '48.5'), ('adguardhome', '1.0.2')}
for key, document in sdk.V2_MANIFESTS.items():
    rule = sdk.verify_manifest_v2(document)
    assert rule['schema'] == 2 and (rule['id'], rule['version']) == key
    assert rule['arch'] == 'aarch64' and rule['model'] == 'GS7'
    assert rule['firmware'] == '3.0.0.6.102_58624' and rule['autostart'] is False
    if rule['id'] == 'memcheck':
        v1 = meta if rule['version'] == '1.0' else upgrade_meta
        assert rule['sha256'] == v1['sha256'] and rule['size'] == v1['size']
        assert rule['uid'] == rule['gid'] == 65534 and rule['permissions'] == ['meminfo.read']
        assert rule['destination'] == 'memcheck.sh' and rule['mode'] == '0600'
    for field, value in (
        ('id', '../memcheck'), ('version', 'latest'), ('model', 'GS7_Air'),
        ('arch', 'armv7'), ('firmware', '*'), ('schema', 2.0), ('size', True),
        ('sha256', '0'*64), ('permissions', rule['permissions'] + ['root']),
        ('permissions', []), ('requires', []), ('autostart', True), ('uid', 0),
        ('gid', 0), ('mode', '0777'), ('destination', '../client'),
        ('destination', '/jffs/scripts/services-start'), ('kind', 'shell'),
        ('url', 'https://example.invalid/'), ('command', 'echo x'),
        ('hooks', ['postinstall']), ('trusted', True), ('publisher', 'external'),
    ):
        reject(sdk.verify_manifest_v2, wire({**rule, field: value}))
    reject(sdk.verify_manifest_v2, document.replace(b'"uid":', b'"uid":0,"uid":'))
    reject(sdk.verify_manifest_v2, document + b'\n')
    rule['permissions'].append('other')
    assert 'other' not in sdk.verify_manifest_v2(document)['permissions']

# Pin the independently reviewed bytes before testing the awk expression.
# No input from an archive is ever executed.
uptime = sdk.UPTIME_V1
uptime_rule = {
    'schema': 2, 'id': 'uptime', 'name': '系统运行时间', 'version': '1.0',
    'model': 'GS7', 'arch': 'aarch64', 'firmware': '3.0.0.6.102_58624',
    'kind': 'diagnostic', 'size': 418,
    'sha256': '35c2222b333e35f17c10d0d50bda953ad5e68857c67c08a6dc22c41c604dc3f1',
    'permissions': ['uptime.read'], 'uid': 48732, 'gid': 48732,
    'destination': 'uptime.sh', 'mode': '0600', 'autostart': False,
    'requires': ['sh', 'awk', 'procfs'],
}
assert len(uptime) == uptime_rule['size']
assert hashlib.sha256(uptime).hexdigest() == uptime_rule['sha256']
assert sdk.verify_manifest_v2(wire(uptime_rule)) == uptime_rule
for fixture, expected in (
        (b'0.01 0.00\n', b'0\n'), (b'123.99 449.51\n', b'123\n'),
        (b'4294967297.70 123456789123.04\n', b'4294967297\n')):
    sample(uptime, fixture, expected, b'/proc/uptime')
for invalid in (b'', b'1\n', b'-1.00 2.00\n', b'1.2 3.45\n', b'2.00 3.00 4.00\n',
                b'1.99 1.00\n1.99 1.00\n', b'1.50 1.12\nprivate\n', b'1.23 private\n',
                b'192.0.2.5 1.00\n', b'12345678901.00 1.00\n', b'1.00 2.00\r\n'):
    sample(uptime, invalid, source_file=b'/proc/uptime')

with tempfile.TemporaryDirectory() as folder:
    root = Path(folder)
    package = root/'uptime.v2.tar.gz'
    opts = ['--id', 'uptime', '--version', '1.0']
    assert cli('pack-v2', *opts, package) == uptime_rule
    assert cli('verify-v2', package) == uptime_rule
    packed = package.read_bytes()
    check_archive(packed, {'manifest.json': wire(uptime_rule), 'payload': uptime})
    check_v2_archive(packed, uptime_rule, uptime)
    source = root/'uptime.sh'
    source.write_bytes(uptime)
    assert cli('pack-v2', *opts, source, root/'copy') == uptime_rule
    assert (root/'copy').read_bytes() == packed
    memory_rule = sdk.verify_manifest_v2(sdk.V2_MANIFESTS['memcheck', '1.0'])
    changed = uptime.replace(b'/proc/uptime', b'/proc/stat  ')
    assert len(changed) == len(uptime) and changed != uptime
    source.write_bytes(changed)
    for args in [(*opts, source), (*opts, SCRIPT), ('--id', 'memcheck', '--version', '1.0'),
                 ('--id', 'uptime', '--version', '1.2'), ('--id', 'ddns-go', '--version', '6.18.2')]:
        cli('pack-v2', *args, root/'bad', ok=False)
        assert not (root/'bad').exists()
    for rule, body in (
        (uptime_rule, changed), (uptime_rule, script), (memory_rule, uptime),
        ({**uptime_rule, 'sha256': hashlib.sha256(changed).hexdigest()}, changed),
        ({**uptime_rule, 'permissions': memory_rule['permissions']}, uptime),
        ({**uptime_rule, 'uid': 65534, 'gid': 65534}, uptime),
        ({**uptime_rule, 'destination': 'memcheck.sh'}, uptime),
    ):
        forged = sdk.ustar([('manifest.json', wire(rule)), ('payload', body)])
        reject(sdk.verify_v2, sdk.compress(forged))
    reject(sdk.verify_v2, packed + sdk.pack_v2(script, 'memcheck', '1.0'))
    assert package.read_bytes() == packed
uptime11 = sdk.UPTIME_V11
uptime_rule11 = dict(uptime_rule, version='1.1', size=679,
                     sha256='163daaefe55acfc7cd75b2d28fcd5c3fab84b39d8282b0fed4f5fb184516c8c8')
assert len(uptime11) == uptime_rule11['size']
assert hashlib.sha256(uptime11).hexdigest() == uptime_rule11['sha256']
assert sdk.verify_manifest_v2(wire(uptime_rule11)) == uptime_rule11
for version, rule in (('', uptime_rule), ('11', uptime_rule11)):
    pin = re.search(r'uptime_pin' + version + r'\[32\]\s*=\s*\{([^}]+)\}', header)[1]
    assert bytes(int(v, 16) for v in pin.split(',')).hex() == rule['sha256']
    assert int(re.search(r'#define GS_UPTIME_BYTES' + version + r' (\d+)', header)[1]) == rule['size']
for fixture, expected in (
        (b'0\n', b'0\n'), (b'000.9\n', b'0\n'), (b'0000123.99999\n', b'123\n'),
        (b'123.0 80\n', b'123\n'), (b'123.12 41.99\n', b'123\n'),
        (b'9999999999.999999999 12345678901234567890.1\n', b'9999999999\n')):
    sample(uptime11, fixture, expected, b'/proc/uptime')
for invalid in (b'', b'.1\n', b'0.\n', b'1.2.3\n', b'1.1234567890\n', b'1.2 0.1234567890\n',
                b'-123.12\n', b'1e12 2.1\n', b'1 2 3\n', b'1\n2\n', b'1\n\n', b'100 extra\n',
                b'1  2\n', b'1 \n', b' 1\n', b'1 4.\n', b'12345678901\n', b'1 123456789012345678901\n'):
    sample(uptime11, invalid, source_file=b'/proc/uptime')
with tempfile.TemporaryDirectory() as folder:
    root = Path(folder)
    package = root/'uptime-1.1.tar.gz'
    options = ['--id', 'uptime', '--version', '1.1']
    assert cli('pack-v2', *options, package) == uptime_rule11
    assert cli('verify-v2', package) == uptime_rule11
    check_v2_archive(package.read_bytes(), uptime_rule11, uptime11)
    for body in (uptime, uptime11[:-1], b'X' + uptime11[1:]):
        source = root/'unapproved'
        source.write_bytes(body)
        cli('pack-v2', *options, source, root/'bad', ok=False)
        assert not (root/'bad').exists()
    for rule, payload in ((uptime_rule11, uptime), (uptime_rule, uptime11)):
        reject(sdk.verify_v2, sdk.compress(sdk.ustar([('manifest.json', wire(rule)), ('payload', payload)])))
print('PASS SDK v2 uptime seconds, malformed input rejection, independent pins and cross-plugin isolation')


with tempfile.TemporaryDirectory() as folder:
    root = Path(folder)
    for source, version in ((SCRIPT, '1.0'), (upgrade_path, '1.1')):
        package = root / f'memcheck-{version}.v2.tar.gz'
        options = ['--id', 'memcheck', '--version', version]
        result = cli('pack-v2', source, package, *options)
        assert result == cli('verify-v2', package)
        payload = source.read_bytes()
        packed = package.read_bytes()
        assert packed == sdk.pack_v2(payload, 'memcheck', version)
        check_v2_archive(packed, result, payload)
        cli('pack-v2', source, package, *options, ok=False)
        assert package.read_bytes() == packed
        cli('verify', package, ok=False)
        reject(sdk.verify_v2, sdk.pack_tar(payload, version=version))
        reject(sdk.verify_v2, sdk.pack(payload, version=version))
        reject(sdk.verify_v2, packed + packed)
        reject(sdk.verify_v2, packed[:-1])
        reject(sdk.verify_v2, packed + b'\0')
        tar = gzip.decompress(packed)
        for altered in (
            tar.replace(b'meminfo.read', b'meminfo.exec'),
            tar.replace(b'memcheck.sh', b'../other.sh'),
            tar.replace(b'awk', b'xxx'),
            tar.replace(b'payload', b'../data'),
            tar[:-1] + b'x', tar + tar, tar[1024:] + tar[:1024],
        ):
            reject(sdk.verify_v2, gzip.compress(altered, mtime=0))
        for extra in ({'url': 'https://example.invalid'}, {'command': 'echo x'}, {'uid': 0}):
            forged = sdk.ustar([('manifest.json', wire({**result, **extra})), ('payload', payload)])
            reject(sdk.verify_v2, sdk.compress(forged))
    for plugin_id, version in (('memcheck', '9'), ('ddns-go', '6.18.2'), ('other', '1.0')):
        cli('pack-v2', SCRIPT, root/'bad', '--id', plugin_id, '--version', version, ok=False)
        assert not (root/'bad').exists()
    reject(sdk.verify_v2, gzip.compress(bytes(sdk.V2_TAR_LIMIT+1), mtime=0))
    reject(sdk.verify_v2, bytes(sdk.V2_PACKAGE_LIMIT+1))
    reject(sdk.verify_v2, sdk.pack_panel((ROOT/'docs/panels/cpu-pulse.json').read_bytes()))
    print('PASS SDK v2 pins, CLI, v1 isolation, permission, destination, command and source rejection')

    release = ROOT/'out/ddns-eval/ddns-go_6.18.2_linux_arm64.tar.gz'
    if release.is_file():
        from ddns_runtime import ARCHIVE_SHA
        official = sdk.read_file(release, 4319464)
        assert hashlib.sha256(official).hexdigest() == ARCHIVE_SHA
        reject(sdk.verify_v2, official)
        payload = gzip.decompress(official)[23552:23552 + ddns['size']]
        source = root/'ddns-go'
        source.write_bytes(payload)
        package = root/'ddns-go.v2.tar.gz'
        options = ['--id', 'ddns-go', '--version', '6.18.2']
        assert cli('pack-v2', source, package, *options) == ddns
        assert cli('verify-v2', package) == ddns
        check_v2_archive(package.read_bytes(), ddns, payload)
        source.write_bytes(b'X' + payload[1:])
        cli('pack-v2', source, root/'bad', *options, ok=False)
        assert not (root/'bad').exists()
        print('PASS SDK v2 pinned DDNS-Go executable round trip and modified file rejection')
    else:
        print('SKIP SDK v2 DDNS-Go positive test, local release unavailable')


def check_dns(key, path, uid, targets):
    manifest = sdk.verify_manifest_v2(sdk.V2_MANIFESTS[key])
    rule = sdk.V2_UPSTREAM[key]
    specs = manifest.get('files', [manifest])
    assert manifest['uid'] == manifest['gid'] == uid
    assert manifest['kind'] == 'service' and manifest['requires'] == ['dns-supervisor']
    assert manifest['permissions'] == ['dns.loopback.listen', 'dns.loopback.query'] + (
        ['dns.rules.read'] if key[0] == 'adguardhome' else [])
    assert [(f['destination'], int(f['mode'], 8), f['size']) for f in specs] == targets
    assert manifest['size'] == sum(f['size'] for f in specs)
    assert len(rule['members']) == len(specs)
    assert len({f['destination'] for f in specs}) == len(specs)
    for n, part in enumerate(specs):
        for field, wrong in [('destination', '../client'), ('mode', '0777'),
                             ('size', part['size'] - 1), ('sha256', 'a' * 64)]:
            altered = json.loads(wire(manifest))
            altered.get('files', [altered])[n][field] = wrong
            reject(sdk.verify_manifest_v2, wire(altered))
    if 'files' in manifest:
        for changed in (specs[::-1], specs[1:], [specs[0]] * 3):
            reject(sdk.verify_manifest_v2, wire({**manifest, 'files': changed}))
    head, length, tail = sdk._v2_layout(wire(manifest))
    # No upstream data needed to test decompression caps and tampered canonical archives.
    for extra in (0, 1):
        forged = gzip.compress(head + bytes(length + len(tail) + extra), mtime=0, compresslevel=1)
        reject(sdk.verified_files_v2, forged)
    reject(lambda data: sdk.pack_v2(data, *key), b'not an official release')
    reject(lambda data: sdk.pack_v2(data, *key), bytes(rule['compressed']))
    if not path.is_file():
        print('SKIP SDK v2', key[0], 'official archive unavailable')
        return

    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        args = ['--id', key[0], '--version', key[1]]
        original = sdk.read_file(path, rule['compressed'])
        reject(sdk.verify_v2, original)
        bad = root/'bad.tgz'
        bad.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
        cli('pack-v2', bad, root/'absent', *args, ok=False)
        bad.write_bytes(original + b'x')
        cli('pack-v2', bad, root/'absent', *args, ok=False)
        assert not (root/'absent').exists()
        package = root/'candidate.tar.gz'
        assert cli('pack-v2', path, package, *args) == manifest
        assert cli('verify-v2', package) == manifest
        packed = package.read_bytes()
        metadata, files = sdk.verified_files_v2(packed)
        assert metadata == manifest and list(files) == [t[0] for t in targets]
        with tarfile.open(fileobj=io.BytesIO(original), mode='r:gz') as upstream:
            expected = [upstream.extractfile(name).read() for name in rule['members']]
        assert files == {name: (mode, data) for (name, mode, _), data in zip(targets, expected)}
        check_v2_archive(packed, manifest, b''.join(expected))
        reject(sdk.verified_files_v2, packed + b'x')
        reject(sdk.verified_files_v2, packed[:-1])
        expanded = bytearray(gzip.decompress(packed))
        offset = len(head)
        for _, _, size in targets:
            expanded[offset] ^= 1
            # Assert the rejection is due to the tampered payload, not an oversized recompression.
            changed = gzip.compress(expanded, compresslevel=9, mtime=0)
            try:
                sdk.verified_files_v2(changed)
            except ValueError as exc:
                assert '摘要' in str(exc), exc
            else:
                raise AssertionError('accepted altered file')
            expanded[offset] ^= 1
            offset += size
        print('PASS SDK v2 pinned', key[0], 'CLI, paths, modes, bytes and each segment mutation')


check_dns(('smartdns', '48.5'), ROOT/'plugins/smartdns/.local/smartdns.tar.gz', 48733,
          [('smartdns/smartdns', 0o500, 5714720), ('smartdns/libc.so', 0o500, 937808),
           ('smartdns/libgcc_s.so.1', 0o400, 452640)])
check_dns(('adguardhome', '1.0.2'), ROOT/'plugins/adguardhome/.local/upstream.tgz', 48734,
          [('adguardhome/AdGuardHome', 0o500, 33620128)])
