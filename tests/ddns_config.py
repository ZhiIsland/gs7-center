"""Offline tests with a synthetic token and reserved domain. No DNS or client."""
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from tools import ddns_config as config
sys.path.pop(0)

DOMAIN = 'router-2.example.invalid'
TOKEN = 'Fake_0-x' * 5
POD_ID = '8123456'
POD_SECRET = 'Test09AB' * 4
POD_INPUT = json.dumps({'provider': 'dnspod', 'domain': DOMAIN, 'id': POD_ID,
                        'secret': POD_SECRET}).encode()
INPUT = json.dumps({'token': TOKEN, 'domain': DOMAIN}).encode()
EXPECTED = (
    '{"dnsconf":[{"ipv4":{"enable":true,"gettype":"url","url":"https://api.ipify.org",'
    '"domains":["' + DOMAIN + '"]},"ipv6":{"enable":false},"dns":{"name":"cloudflare",'
    '"secret":"' + TOKEN + '"}}],"notallowwanaccess":true}\n'
).encode()


def reject(fn, *args):
    try:
        fn(*args)
    except (ValueError, OSError):
        return
    raise AssertionError('invalid data accepted')


POD_EXPECTED = EXPECTED.replace(
    b'"cloudflare","secret":"' + TOKEN.encode(),
    b'"dnspod","id":"' + POD_ID.encode() + b'","secret":"' + POD_SECRET.encode())


def formats():
    assert config.build_dnspod(DOMAIN, POD_ID, POD_SECRET) == POD_EXPECTED
    config.validate_config(POD_EXPECTED)
    for identifier in ('1', '1234567890'):
        config.validate_config(config.build_dnspod(DOMAIN, identifier, POD_SECRET))
    for identifier in (None, 1, True, [], '0', '01', '12345678901', 'a1', '1,2'):
        reject(config.build_dnspod, DOMAIN, identifier, POD_SECRET)
    for secret in (None, True, [], POD_SECRET[1:], POD_SECRET + 'a', '_' * 32, 'a,' * 16):
        reject(config.build_dnspod, DOMAIN, POD_ID, secret)
    for original, replacement in ((b'dnspod', b'callback'), (b'dnspod', b'cloudflare'),
                                  (POD_ID.encode(), b'01'), (POD_SECRET.encode(), TOKEN.encode()),
                                  (b'"id":', b'"id":"1","id":')):
        reject(config.validate_config, POD_EXPECTED.replace(original, replacement))
    assert config.build_config(DOMAIN, TOKEN) == EXPECTED
    config.validate_config(EXPECTED)
    longest = '.'.join(['x' * 63] * 3 + ['y' * 61])
    for name in ('a.aa', '0.x-1.example.invalid', longest):
        config.validate_config(config.build_config(name, TOKEN))
    for name in (None, 1, [], {}, '', 'x', 'ab.c', 'a.b2', 'a..bc', 'x.yz.', 'x.yz\n',
                 'UPPER.invalid', '.example.invalid', '-x.invalid', 'x-.invalid',
                 'a_b.invalid', '*.invalid', 'a.invalid?proxied=true', 'x.invalid:443',
                 'a.invalid,other.invalid', 'a.invalid\x00', '例子.invalid', '127.0.0.1',
                 'a' * 64 + '.invalid', longest + 'y', 'https://example.invalid'):
        reject(config.build_config, name, TOKEN)
    for token in (None, True, [], {}, TOKEN[1:], TOKEN + 'a', TOKEN[1:] + '\n',
                  ' ' + TOKEN[1:], '日' * 40, '$' * 40, '"' * 40):
        reject(config.build_config, DOMAIN, token)
    for original, replacement in (
        (b'cloudflare', b'callback'), (b'url', b'cmd'), (b'api.ipify.org', b'example.invalid'),
        (b'"ipv4":', b'"ipv4":{}, "ipv4":'), (b'false', b'true'),
        (b'"dns":', b'"cmd":"true","dns":'), (b'true}', b'false}'),
        (b'"dnsconf":', b'"webhook":{},"dnsconf":'), (b'\n', b''),
        (b'\n', b'\n---\n{}'), (b'\n', b'\n\x00'), (b'router-2', b'router_2'),
        (TOKEN.encode(), b'X' * 39),
    ):
        reject(config.validate_config, EXPECTED.replace(original, replacement))
    for raw in (b'{}', b'[]', b'{"dnsconf":[]}', b'{"dnsconf":[null]}', b'\xff', b'[' * 1500):
        reject(config.validate_config, raw)


def cli(output, raw=INPUT, ok=False):
    result = subprocess.run([sys.executable, '-B', ROOT / 'tools/ddns_config.py', output],
                            input=raw, capture_output=True, timeout=10, umask=0o777)
    assert result.returncode == (0 if ok else 2)
    assert not result.stdout and bool(result.stderr) != ok
    assert TOKEN.encode() not in result.stderr and DOMAIN.encode() not in result.stderr
    assert POD_SECRET.encode() not in result.stderr and POD_ID.encode() not in result.stderr
    assert b'Traceback' not in result.stderr


def filesystem(root):
    path = root / 'config.yaml'
    for raw in (POD_INPUT.replace(b'dnspod', b'callback'), POD_INPUT.replace(b'id"', b'cmd"'),
                POD_INPUT[:-1] + b',"token":"other"}', POD_INPUT.replace(POD_ID.encode(), b'0'),
                INPUT[:-1], INPUT + b'{}', INPUT + b' ' * config.INPUT_LIMIT, b'[]', b'{}',
                INPUT[:-1] + b',"token":"x"}', INPUT[:-1] + b',"domain":"x.yz"}',
                INPUT[:-1] + b',"cmd":"true"}', INPUT[:-1] + b',"url":"http://example.invalid"}',
                INPUT.replace(b'router-2', b'router-2?'), b'\xff' + INPUT):
        cli(path, raw)
        assert not list(root.iterdir())
    with patch.object(os, 'fsync', side_effect=OSError('simulated failure')):
        reject(config.publish, path, EXPECTED)
    assert not list(root.iterdir())
    alias = root / 'alias'
    alias.symlink_to(path)
    cli(alias)
    assert alias.is_symlink() and not path.exists()
    directory = root / 'linked'
    directory.symlink_to(root, target_is_directory=True)
    cli(directory / path.name)
    root.chmod(0o755)
    cli(path)
    root.chmod(0o700)
    assert not path.exists()
    cli(path, ok=True)
    info = path.lstat()
    assert stat.S_ISREG(info.st_mode) and info.st_nlink == 1
    assert stat.S_IMODE(info.st_mode) == 0o600 and path.read_bytes() == EXPECTED
    cli(path, INPUT.replace(b'router-2', b'other'))
    assert path.stat().st_ino == info.st_ino and path.read_bytes() == EXPECTED
    assert set(root.iterdir()) == {path, alias, directory}
    pod = root / 'pod.yaml'
    cli(pod, POD_INPUT, ok=True)
    assert pod.read_bytes() == POD_EXPECTED and stat.S_IMODE(pod.stat().st_mode) == 0o600


if __name__ == '__main__':
    formats()
    with tempfile.TemporaryDirectory() as work:
        filesystem(Path(work).resolve())
    print('PASS offline Cloudflare and DNSPod A configuration, canonical bytes, private output and redaction')
