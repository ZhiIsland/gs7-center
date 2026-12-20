"""E3 lab: two SmartDNS identities, test-only relay, staged rule replacement."""
from contextlib import contextmanager
import os
from pathlib import Path
import platform
import signal
import socket
import socketserver
import subprocess
import sys
import threading
import time

import dns_filter as rules
from dns_identity import check_access, check_identity, wait_for
import dns_pair as pair
import guard
import smart

# Avoid privileged ports even in the private namespace.
pair.STOCK = (guard.HOST, 15554)
TRIAL = (guard.HOST, 19854)
CACHE_HOME = Path('/tmp/cache')
FILTER_HOME = Path('/tmp/filter')


def notify(name):
    (Path('/tmp') / name).touch(exist_ok=False)


def ports(uid, expected):
    for table in ('tcp', 'udp', 'tcp6', 'udp6'):
        seen = set()
        for line in Path('/proc/net', table).read_text().splitlines()[1:]:
            cols = line.split()
            if int(cols[7]) == uid and cols[3] == ('0A' if table.startswith('tcp') else '07'):
                address, number = cols[1].split(':')
                assert address == '0100007F', 'unexpected non-loopback listener'
                seen.add(int(number, 16))
        assert seen == (set() if table.endswith('6') else expected), (uid, table, seen)


def cache():
    smart.UPSTREAM = pair.STOCK
    with pair.managed(smart.start(CACHE_HOME)) as first:
        pair.ready(first, smart.BIND[1])
        check_identity(first.pid, 48733)
        ports(48733, {smart.BIND[1]})
        notify('cache-ready')
        wait_for('pause', first)
        first.send_signal(signal.SIGSTOP)
        try:
            notify('paused')
            wait_for('resume', first)
        finally:
            first.send_signal(signal.SIGCONT)
        wait_for('crash-cache', first)
        first.kill()
        assert first.wait(timeout=3) == -9
    ports(48733, set())
    notify('cache-down')
    wait_for('restart-cache')
    with pair.managed(smart.start(CACHE_HOME)) as second:
        pair.ready(second, smart.BIND[1])
        check_identity(second.pid, 48733)
        notify('cache-restored')
        wait_for('finish', second)
    assert second.returncode == 0
    notify('cache-stopped')


@contextmanager
def filtering(config, endpoint):
    root = FILTER_HOME
    with pair.managed(subprocess.Popen([
            root/'libc.so', '--library-path', str(root), root/'smartdns',
            '-f', '-p', '-', '-c', config], cwd=root, env={'HOME': str(root)},
            stdin=subprocess.DEVNULL)) as proc:
        deadline = time.monotonic() + 5
        while True:
            assert proc.poll() is None and time.monotonic() < deadline, 'no DNS listener'
            try:
                with socket.create_connection(endpoint, timeout=.2):
                    break
            except OSError:
                time.sleep(.03)
        check_identity(proc.pid, 48734)
        ports(48734, {endpoint[1], guard.PORT})
        yield proc


def blocks(endpoint):
    for tcp in (False, True):
        for kind in rules.ANSWERS:
            for name in (guard.AD, rules.CHILD):
                assert rules.query(name, kind, tcp=tcp, endpoint=endpoint) == 'blocked'


def update(root, active):
    # Candidate and old rules run on different loopback ports. No client switching here.
    previous = active.read_bytes()
    candidate = None
    stage = root/'trial.conf'
    for bad in (True, False):
        data = rules.EXPANDED + ((guard.GOOD + '\n').encode() if bad else b'')
        smart.BIND = TRIAL
        stage.write_text(rules.config(data, guard.sha(data)))
        try:
            with filtering(stage, TRIAL):
                blocks(TRIAL)
                assert rules.query(guard.EXTRA, 1, endpoint=TRIAL) == 'blocked'
                accepted = rules.query(guard.GOOD, 1, endpoint=TRIAL) == 'address'
                assert accepted != bad
                # The old instance must continue allowing EXTRA during both trials.
                blocks(pair.FILTER)
                for name in (guard.GOOD, guard.EXTRA):
                    assert rules.query(name, 1, endpoint=pair.FILTER) == 'address'
            assert active.read_bytes() == previous
            if accepted:
                smart.BIND = pair.FILTER
                candidate = rules.config(data, guard.sha(data)).encode('ascii')
        finally:
            stage.unlink(missing_ok=True)
    assert candidate and candidate != previous
    print('PASS new rules staged separately, false positive rejected, old instance still answering')
    return candidate


def replace(active, data):
    stage = active.with_suffix('.next')
    stage.write_bytes(data)
    stage.replace(active)


def filtering_service():
    wait_for('cache-ready')
    smart.BIND = pair.FILTER
    smart.UPSTREAM = pair.RELAY
    active = FILTER_HOME/'active.conf'
    active.write_text(rules.config(rules.BASE, guard.sha(rules.BASE)))
    with filtering(active, pair.FILTER) as first:
        notify('filter-ready')
        wait_for('pause-filter', first)
        first.send_signal(signal.SIGSTOP)
        try:
            _, status = os.waitpid(first.pid, os.WUNTRACED)
            assert os.WIFSTOPPED(status) and os.WSTOPSIG(status) == signal.SIGSTOP
            ports(48734, {guard.PORT})
            notify('filter-paused')
            wait_for('resume-filter', first)
        finally:
            first.send_signal(signal.SIGCONT)
        blocks(pair.FILTER)
        notify('filter-resumed')
        wait_for('update', first)
        candidate = update(FILTER_HOME, active)
        first.kill()
        assert first.wait(timeout=3) == -9
    ports(48734, set())
    notify('filter-down')
    wait_for('restart-filter')
    previous = active.read_bytes()
    # Simulate losing the first blocking rule between a successful trial and
    # deployment. Check both the bytes and actual DNS behavior before acceptance.
    broken = candidate.replace(b'address /ad.gs7.test/#\n', b'')
    assert broken != candidate
    replace(active, broken)
    if active.read_bytes() != candidate:
        replace(active, previous)
    assert active.read_bytes() == previous
    with filtering(active, pair.FILTER):
        blocks(pair.FILTER)
        guard.query(guard.PORT, guard.EXTRA)
    print('PASS damaged deployment rejected, previous rules restarted and checked')
    replace(active, candidate)
    assert active.read_bytes() == candidate
    with filtering(active, pair.FILTER) as second:
        blocks(pair.FILTER)
        guard.query(guard.PORT, guard.GOOD)
        assert rules.query(guard.EXTRA, 1, endpoint=pair.FILTER) == 'blocked'
        notify('filter-restored')
        wait_for('finish', second)
    assert second.returncode == 0
    notify('filter-stopped')


def fallback(relay):
    before = relay.stock_count
    start = time.monotonic()
    guard.query(guard.PORT, guard.GOOD, timeout=1)
    elapsed = time.monotonic() - start
    assert relay.route == 'stock' and relay.stock_count == before+1 and elapsed < 1
    blocks(pair.FILTER)
    print('PASS cache fallback with filtering in %.1f ms' % (elapsed*1000))


# Count before either the relay or stock stub drops unsupported names.
RESTRICTED = tuple(rules.question(name, kind)
                   for name in (guard.AD, rules.CHILD) for kind in rules.ANSWERS)


class ObservedUDP(socket.socket):
    restricted = 0

    def recvfrom(self, *args):
        packet, peer = super().recvfrom(*args)
        if packet[12:].lower().startswith(RESTRICTED):
            self.restricted += 1
        return packet, peer


class ObservedStock(pair.Stock):
    def handle(self):
        if self.request[0][12:].lower().startswith(RESTRICTED):
            self.server.restricted += 1
        super().handle()


def unavailable(paused):
    # A listening port and even a successful TCP handshake are not a DNS answer.
    expected = socket.timeout if paused else ConnectionRefusedError
    for tcp in (False, True):
        for name, kind in ((guard.AD, 1), (rules.CHILD, 28)):
            try:
                rules.query(name, kind, tcp=tcp, endpoint=pair.FILTER)
            except expected:
                continue
            raise AssertionError('unavailable filter answered a DNS query')


def exercise(server, relay):
    notify('stock-ready')
    wait_for('filter-ready')
    # ready() warmed GOOD directly. Two adjacent identical questions can share
    # one filter lookup. Exercise the blocked names between UDP and TCP so each
    # allowed probe independently reaches the relay, without a timing sleep.
    def check_counts(phase, expected):
        actual = (server.queries, relay.cache_count, relay.stock_count,
                  relay.failed, relay.sock.restricted, server.restricted)
        assert actual == ([guard.GOOD], expected, 0, 0, 0, 0), (phase, actual)

    check_counts('warmup', 0)
    for expected, tcp in enumerate((False, True), start=1):
        transport = 'TCP' if tcp else 'UDP'
        assert rules.query(guard.GOOD, 1, tcp=tcp, endpoint=pair.FILTER) == 'address'
        check_counts(transport + ' allowed', expected)
        blocks(pair.FILTER)
        check_counts(transport + ' blocked controls', expected)
    print('PASS warm cache: one stock query, independent UDP and TCP hits, no fallback or blocked leakage')
    notify('pause-filter')
    wait_for('filter-paused')
    try:
        unavailable(paused=True)
    finally:
        notify('resume-filter')
    wait_for('filter-resumed')
    blocks(pair.FILTER)
    for tcp in (False, True):
        assert rules.query(guard.GOOD, 1, tcp=tcp, endpoint=pair.FILTER) == 'address'
    assert relay.sock.restricted == server.restricted == 0
    print('PASS filter stall: UDP/TCP timeout, no blocked queries upstream, allowed and blocked answers restored')
    notify('pause')
    wait_for('paused')
    fallback(relay)
    server.offline.set()
    try:
        guard.query(guard.PORT, guard.EXTRA, servfail=True, timeout=5)
        assert relay.failed > 0
        blocks(pair.FILTER)
    finally:
        server.offline.clear()
    fallback(relay)
    server.flaky.set()
    notify('resume')
    deadline = time.monotonic()+5
    while server.health_count < 3:
        assert relay.route == 'stock' and time.monotonic() < deadline
        time.sleep(.03)
    assert relay.route == 'stock'
    server.flaky.clear()
    pair.recover(relay)
    notify('crash-cache')
    wait_for('cache-down')
    fallback(relay)
    notify('restart-cache')
    wait_for('cache-restored')
    pair.recover(relay)
    print('PASS double outage, intermittent health rejected, two-probe recovery after crash')
    notify('update')
    wait_for('filter-down')
    unavailable(paused=False)
    assert relay.sock.restricted == server.restricted == 0
    print('PASS filter exit: UDP/TCP refused without automatic bypass')
    # Explicit probes of the alternatives. They provide resolution without protection.
    for target in (pair.STOCK, smart.BIND):
        guard.query(target[1], guard.AD)
    assert server.restricted >= 2 and relay.sock.restricted == 0
    explicit = server.restricted
    print('filter down: stock and cache are UNFILTERED')
    notify('restart-filter')
    wait_for('filter-restored')
    blocks(pair.FILTER)
    guard.query(guard.PORT, guard.GOOD)
    assert rules.query(guard.EXTRA, 1, endpoint=pair.FILTER) == 'blocked'
    ports(48733, {smart.BIND[1]})
    ports(48734, {guard.PORT})
    notify('finish')
    for role in ('filter', 'cache'):
        wait_for(role+'-stopped')
    assert not rules.listeners()
    unavailable(paused=False)
    assert relay.sock.restricted == 0 and server.restricted == explicit
    guard.query(pair.STOCK[1], guard.AD)


def stock():
    routes = pair.preflight()
    assert TRIAL not in (*routes, pair.STOCK)
    with socketserver.UDPServer(pair.STOCK, ObservedStock) as server, ObservedUDP(type=socket.SOCK_DGRAM) as sock:
        server.restricted = 0
        server.queries = []
        server.offline = threading.Event()
        server.health_count = 0
        server.flaky = threading.Event()
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        relay = pair.Relay(sock)
        relay.routes = routes
        relay.start()
        try:
            exercise(server, relay)
        finally:
            relay.done.set()
            relay.join(timeout=2)
            server.shutdown()
            worker.join(timeout=2)
        assert not relay.is_alive() and not worker.is_alive()
    for address in (smart.BIND, pair.STOCK, pair.RELAY, pair.FILTER, TRIAL):
        with socket.socket(type=socket.SOCK_DGRAM) as probe:
            probe.bind(address)
    print('PASS separate SmartDNS identities, cache reuse, no management TCP, recovery and stop')


if __name__ == '__main__':
    if not __debug__ or platform.machine() != 'aarch64' or not Path('/.dockerenv').exists() or socket.if_nameindex() != [(1, 'lo')]:
        raise SystemExit('isolated ARM64 test only')
    os.umask(0o077)
    role = sys.argv[1]
    check_identity('self', {'cache': 48733, 'filter': 48734, 'stock': 65534}[role])
    if role == 'stock':
        stock()
    else:
        root, other = (CACHE_HOME, FILTER_HOME) if role == 'cache' else (FILTER_HOME, CACHE_HOME)
        root.mkdir(mode=0o700)
        smart.unpack(Path('/input.tar.gz'), root)
        notify(role+'-unpacked')
        wait_for('stock-ready')
        wait_for(('filter' if role == 'cache' else 'cache')+'-unpacked')
        check_access(other)
        (cache if role == 'cache' else filtering_service)()
