"""Exercise separate service identities only in the isolated dns_identity.sh fixture."""
import os
from pathlib import Path
import platform
import re
import socket
import socketserver
import subprocess
import sys
import time

import guard
import plugin_sdk
import smart

STOCK = (guard.HOST, 15554)
TEMP = Path('/tmp')
CACHE = TEMP / 'smartdns'
FILTER = TEMP / 'adguardhome'
require = guard.require


def wait_for(name, process=None):
    deadline = time.monotonic() + 30
    while not (TEMP / name).is_file():
        require(time.monotonic() < deadline, 'timeout waiting for ' + name)
        require(process is None or process.poll() is None, 'unexpected service exit')
        time.sleep(.05)


def check_identity(pid, uid):
    status = Path(f'/proc/{pid}/status').read_text()
    for field in ('Uid', 'Gid'):
        require(re.search(rf'^{field}:(.*)$', status, re.M)[1].split() == [str(uid)] * 4, 'unexpected identity')
    require(re.search(r'^CapEff:\s+0+$', status, re.M), 'unexpected capabilities')
    require(re.search(r'^NoNewPrivs:\s+1$', status, re.M), 'missing no-new-privileges')
    groups = re.search(r'^Groups:(.*)$', status, re.M)[1].split()
    require(set(groups) <= {str(uid)}, 'shared group')


def check_access(other):
    require(other.is_dir(), 'other service directory missing')
    try:
        list(other.iterdir())
    except PermissionError:
        pass
    else:
        raise AssertionError('other service configuration accessible')
    try:
        (other / 'unexpected').touch(exist_ok=False)
    except PermissionError:
        pass
    else:
        raise AssertionError('other service directory writable')


def check_listeners(uid, port):
    for protocol in ('tcp', 'udp', 'tcp6', 'udp6'):
        rows = Path('/proc/net/' + protocol).read_text().splitlines()[1:]
        seen = set()
        for line in rows:
            cols = line.split()
            if int(cols[7]) != uid or cols[3] != ('0A' if protocol.startswith('tcp') else '07'):
                continue
            address, number = cols[1].split(':')
            require(address == '0100007F', 'non-loopback listener')
            seen.add(int(number, 16))
        expected = {port} if not protocol.endswith('6') else set()
        if protocol == 'tcp' and uid == 48734:
            # The upstream test setup also has a loopback-only management listener.
            expected.add(19882)
        require(seen == expected, f'{uid} {protocol} unexpected ports {seen}')


def service(role, uid):
    cache = role == 'smartdns'
    root, other = (CACHE, FILTER) if cache else (FILTER, CACHE)
    root.mkdir(mode=0o700)
    wait_for('stock-ready')
    if cache:
        smart.UPSTREAM = STOCK
        smart.unpack(Path('/input.tar.gz'), root)
        process = smart.start(root)
    else:
        wait_for('smartdns-ready')
        guard.CONFIG = guard.CONFIG.replace('127.0.0.1:53"', f'127.0.0.1:{smart.BIND[1]}"')
        program = guard.install(root)
        rules = (guard.AD + '\n').encode()
        guard.apply_rules(program, rules, guard.sha(rules))
        process = subprocess.Popen([program, '-w', root, '-c', root / 'config.yaml', '--no-check-update'],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        port = smart.BIND[1] if cache else guard.PORT
        deadline = time.monotonic() + 8
        while True:
            require(process.poll() is None and time.monotonic() < deadline, 'startup failed')
            try:
                guard.query(port, guard.GOOD)
                break
            except OSError:
                time.sleep(.05)
        check_identity(process.pid, uid)
        (TEMP / (role + '-ready')).touch()
        wait_for('adguardhome-ready', process)
        check_access(other)
        check_listeners(uid, port)
        (TEMP / (role + '-checked')).touch()
        wait_for('finish', process)
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
        require(process.returncode == 0, 'unclean exit')
    (TEMP / (role + '-stopped')).touch()
    print('PASS', role, uid, 'isolated directory, service identity, restricted listeners')


def stock():
    with socketserver.UDPServer(STOCK, guard.Resolver) as server:
        server.queries = []
        server.timeout = .05
        (TEMP / 'stock-ready').touch()
        deadline = time.monotonic() + 45
        while not all((TEMP / (role + '-checked')).is_file() for role in ('smartdns', 'adguardhome')):
            require(time.monotonic() < deadline, 'service readiness timeout')
            server.handle_request()
        # GOOD is already cached and AD is locally blocked. No upstream response is needed.
        guard.query(guard.PORT, guard.GOOD)
        guard.query(guard.PORT, guard.AD, blocked=True)
        require(server.queries == [guard.GOOD], 'unexpected upstream traffic')
        (TEMP / 'finish').touch()
        for role in ('smartdns', 'adguardhome'):
            wait_for(role + '-stopped')
        print('PASS two identities, cache and filtering with one upstream lookup')


if __name__ == '__main__':
    require(platform.machine() == 'aarch64' and Path('/.dockerenv').exists()
            and socket.if_nameindex() == [(1, 'lo')], 'use tests/dns_identity.sh')
    os.umask(0o077)
    role = sys.argv[1]
    if role == 'stock':
        check_identity('self', 65534)
        stock()
    else:
        version = {'smartdns': '48.5', 'adguardhome': '1.0.2'}[role]
        meta = plugin_sdk.verify_manifest_v2(plugin_sdk.V2_MANIFESTS[role, version])
        require(meta['gid'] == meta['uid'], 'unexpected group')
        check_identity('self', meta['uid'])
        service(role, meta['uid'])
