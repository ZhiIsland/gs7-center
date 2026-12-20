"""Offline UDP chain: AdGuard Home -> test relay -> SmartDNS -> stock stub."""
from contextlib import contextmanager
import errno
import os
from pathlib import Path
import platform
import signal
import socket
import socketserver
import struct
import subprocess
import tempfile
import threading
import time
import guard
import smart
import plugin_sdk as sdk
import plugin_store as store

STOCK = (guard.HOST, 53)
RELAY = (guard.HOST, 15553)
WAIT = 0.12
HEALTH = 'check{:06d}.gs7.test'


FILTER = (guard.HOST, guard.PORT)


def validate_routes(routes):
    """Both the primary and the fallback path must terminate at the isolated stub."""
    def visit(node, seen):
        if node == STOCK:
            return
        if node in seen or node not in routes or not routes[node]:
            raise ValueError('upstream loop or unapproved resolver')
        for target in routes[node]:
            visit(target, seen | {node})

    if set(routes) != {FILTER, RELAY, smart.BIND} or len({FILTER, RELAY, smart.BIND, STOCK}) != 4:
        raise ValueError('endpoint conflict')
    for node in routes:
        visit(node, set())
    if routes != {FILTER: (RELAY,), RELAY: (smart.BIND, STOCK), smart.BIND: (STOCK,)}:
        raise ValueError('unexpected forwarding chain')


def require_free_endpoints():
    for address in (FILTER, RELAY, smart.BIND):
        for protocol in (socket.SOCK_STREAM, socket.SOCK_DGRAM):
            with socket.socket(type=protocol) as probe:
                probe.bind(address)


def preflight():
    routes = {FILTER: (RELAY,), RELAY: (smart.BIND, STOCK), smart.BIND: (STOCK,)}
    validate_routes(routes)
    for change in ({smart.BIND: (FILTER,)}, {RELAY: (smart.BIND, RELAY)},
                   {FILTER: (FILTER,)}, {FILTER: (STOCK,)}, {smart.BIND: ((guard.HOST, 10053),)}):
        try:
            validate_routes({**routes, **change})
        except ValueError:
            continue
        raise AssertionError('invalid route accepted')
    for address in (FILTER, RELAY, smart.BIND):
        for protocol in (socket.SOCK_STREAM, socket.SOCK_DGRAM):
            with socket.socket(type=protocol) as owner:
                owner.bind(address)
                try:
                    require_free_endpoints()
                except OSError as exc:
                    if exc.errno != errno.EADDRINUSE:
                        raise
                else:
                    raise AssertionError('occupied port accepted')
                guard.require(owner.getsockname() == address, 'original owner changed')
    require_free_endpoints()
    print('PASS primary and fallback loops, unknown upstream, bypass and port conflicts rejected')
    return routes


class Stock(guard.Resolver):
    def handle(self):
        if self.server.offline.is_set():
            return
        packet, udp = self.request
        q = packet[12:12+len(guard.question(HEALTH.format(0)))]
        if not q.startswith(b'\x0bcheck') or not q[6:12].isdigit() or (
                q != guard.question(HEALTH.format(int(q[6:12])))):
            return super().handle()
        self.server.health_count += 1
        if self.server.flaky.is_set() and self.server.health_count % 2 == 0:
            return
        # Zero TTL. Replies from cached ordinary names cannot qualify as recovery.
        answer = packet[:2] + struct.pack('!5H', 0x8180, 1, 1, 0, 0) + q
        udp.sendto(answer + struct.pack('!HHHIH', 0xc00c, 1, 1, 0, 4) + guard.IP,
                   self.client_address)


def exchange(target, packet):
    """Only the three fixed A questions used by this fixture, never real traffic."""
    with socket.socket(type=socket.SOCK_DGRAM) as sock:
        sock.settimeout(WAIT)
        sock.connect(target)
        sock.send(packet)
        reply = sock.recv(4096)
    end = packet.index(b'\0', 12) + 5
    if (len(reply) < end or reply[:2] != packet[:2] or not reply[2] & 0x80
            or reply[3] & 15 or reply[4:8] != b'\0\1\0\1'
            or reply[12:end] != packet[12:end] or not reply.endswith(guard.IP)):
        raise OSError('unexpected upstream response')
    return reply


class Relay(threading.Thread):
    """Lab-only failover inside the filter, with two probes before returning to cache."""
    def __init__(self, sock):
        super().__init__(daemon=True)
        self.sock = sock
        self.done = threading.Event()
        self.route = 'cache'
        self.serial = 0
        self.probes = 0
        self.stock_count = 0
        self.cache_count = 0
        self.failed = 0
        self.next_check = 0

    def handle(self, packet):
        if self.route == 'cache':
            try:
                answer = exchange(self.routes[RELAY][0], packet)
                self.cache_count += 1
                return answer
            except OSError:
                self.route = 'stock'
                self.probes = 0
                self.next_check = time.monotonic() + WAIT
        try:
            answer = exchange(self.routes[RELAY][1], packet)
            self.stock_count += 1
            return answer
        except OSError:
            self.failed += 1
            end = packet.index(b'\0', 12) + 5
            return packet[:2] + struct.pack('!5H', 0x8182, 1, 0, 0, 0) + packet[12:end]

    def run(self):
        self.sock.bind(RELAY)
        self.sock.settimeout(.03)
        while not self.done.is_set():
            if self.route == 'stock' and time.monotonic() >= self.next_check:
                try:
                    self.serial += 1
                    guard.query(smart.BIND[1], HEALTH.format(self.serial), timeout=WAIT)
                    self.probes += 1
                    if self.probes == 2:
                        self.route = 'cache'
                except (OSError, ValueError, struct.error):
                    self.probes = 0
                self.next_check = time.monotonic() + WAIT
            try:
                packet, peer = self.sock.recvfrom(4096)
            except TimeoutError:
                continue
            if any(packet[12:].startswith(guard.question(name)) for name in (guard.GOOD, guard.EXTRA)):
                self.sock.sendto(self.handle(packet), peer)


@contextmanager
def managed(process):
    try:
        yield process
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=3)
                raise


def ready(process, port):
    deadline = time.monotonic() + 5
    while True:
        guard.require(process.poll() is None and time.monotonic() < deadline, 'service not ready')
        try:
            guard.query(port, guard.GOOD)
            return
        except OSError:
            time.sleep(.05)


def recover(relay):
    deadline = time.monotonic() + 3
    while relay.route != 'cache':
        guard.require(relay.is_alive() and time.monotonic() < deadline, 'recovery timeout')
        time.sleep(.03)
    guard.require(relay.probes == 2, 'premature recovery')
    before = relay.cache_count
    guard.query(guard.PORT, guard.GOOD)
    guard.require(relay.cache_count == before + 1, 'cache not reconnected')


def fallback(relay):
    before = relay.stock_count
    started = time.monotonic()
    guard.query(guard.PORT, guard.GOOD, timeout=1)
    elapsed = time.monotonic() - started
    guard.require(relay.route == 'stock' and relay.stock_count == before + 1 and elapsed < 1,
                  'fallback failed or late')
    guard.query(guard.PORT, guard.AD, blocked=True)
    print('filtered stock fallback in %.1f ms' % (elapsed * 1000))


@contextmanager
def installed(root, plugin, version, source):
    package = sdk.pack_v2(Path(source).read_bytes(), plugin, version)
    guard.require(store.transact(root, plugin, 'install', package) == [version], 'install failed')
    del package
    installed_dir = None
    try:
        with store.locked(root, plugin) as home:
            [(active, folder)] = store.current(home, plugin)
            installed_dir = home / folder
            guard.require(active == version, 'wrong version')
            store.inspect(home / folder, plugin, version)
            # An active service must not lose its program to an uninstall.
            try:
                store.transact(root, plugin, 'remove')
            except BlockingIOError:
                pass
            else:
                raise AssertionError('uninstall accepted while in use')
            yield home / folder / plugin
            store.inspect(home / folder, plugin, version)
    finally:
        guard.require(not store.transact(root, plugin, 'remove'), 'remove failed')
        guard.require(not store.transact(root, plugin, 'status'), 'still installed')
        guard.require(installed_dir is None or not installed_dir.exists(), 'program files remain')


def run(root, server, relay):
    catalog = root / 'store'
    catalog.mkdir(mode=0o700)
    with installed(catalog, 'smartdns', '48.5', '/input.tar.gz') as cache:
        with installed(catalog, 'adguardhome', '1.0.2', '/bundle.tar.gz') as service:
            exercise(root, server, relay, cache, service / 'AdGuardHome')
        guard.require((cache / 'smartdns').is_file(), 'removing filter removed cache')
    print('PASS SDK v2 installation, busy refusal, verified files, independent removal')


def exercise(root, server, relay, cache, program):
    smart.UPSTREAM, = relay.routes[smart.BIND]
    target, = relay.routes[FILTER]
    guard.require(guard.CONFIG.count('127.0.0.1:53"') == 1, 'unexpected upstream setting')
    guard.CONFIG = guard.CONFIG.replace('127.0.0.1:53"', f'{target[0]}:{target[1]}"')
    rule = (guard.AD + '\n').encode()
    guard.apply_rules(program, rule, guard.sha(rule), work=root)
    config = root / 'config.yaml'
    saved = config.read_bytes()
    try:
        guard.apply_rules(program, rule[:-1], guard.sha(rule), work=root)
    except ValueError:
        guard.require(config.read_bytes() == saved, 'bad rules replaced working config')
    else:
        raise AssertionError('bad rules accepted')
    with managed(smart.start(cache, work=root)) as first:
        ready(first, smart.BIND[1])
        guard.require(server.queries == [guard.GOOD], 'cold query did not reach stock DNS')
        for crash in (True, False):
            server.queries.clear()
            guard.exercise(root, server, crash=crash, program=program)
            expected = [guard.EXTRA, guard.AD, guard.GOOD] if crash else [guard.AD, guard.GOOD]
            guard.require(server.queries == expected, 'unexpected upstream queries')
            guard.require(first.poll() is None, 'filter exit stopped SmartDNS')
        server.queries.clear()
        with managed(subprocess.Popen(
                [program, '-w', root, '-c', root / 'config.yaml', '--no-check-update'],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)) as active:
            ready(active, guard.PORT)
            # Live but stalled, including failure of the fallback target.
            first.send_signal(signal.SIGSTOP)
            try:
                fallback(relay)
                server.offline.set()
                try:
                    guard.query(guard.PORT, guard.EXTRA, servfail=True, timeout=1)
                    guard.require(relay.failed >= 1, 'double outage not observed')
                    guard.query(guard.PORT, guard.AD, blocked=True)
                finally:
                    server.offline.clear()
                fallback(relay)
            finally:
                server.flaky.set()
                first.send_signal(signal.SIGCONT)
            # A cached ordinary name or one transient response must not reconnect.
            deadline = time.monotonic() + 3
            while server.health_count < 3:
                guard.require(time.monotonic() < deadline and relay.route == 'stock',
                              'unstable cache treated as recovered')
                time.sleep(.03)
            fallback(relay)
            server.flaky.clear()
            recover(relay)
            first.kill()
            guard.require(first.wait(timeout=3) == -9, 'cache did not exit')
            fallback(relay)
            with managed(smart.start(cache, work=root)) as second:
                ready(second, smart.BIND[1])
                recover(relay)
                before = len(server.queries)
                guard.query(guard.PORT, guard.GOOD)
                guard.query(guard.PORT, guard.AD, blocked=True)
                guard.require(len(server.queries) == before and guard.AD not in server.queries,
                              'cache miss or blocked domain leaked')
                active.terminate()
                guard.require(active.wait(timeout=3) == 0, 'filter shutdown failed')
            guard.require(second.returncode == 0, 'cache shutdown failed')
    guard.query(53, guard.AD)
    print('filter stopped: explicit stock query is UNFILTERED')


def main():
    guard.require(platform.machine() == 'aarch64' and os.geteuid() == 65534
                  and Path('/.dockerenv').exists() and socket.if_nameindex() == [(1, 'lo')],
                  'use tests/dns_pair.sh')
    os.umask(0o077)
    routes = preflight()
    with socketserver.UDPServer(STOCK, Stock) as server, socket.socket(type=socket.SOCK_DGRAM) as sock:
        server.queries = []
        server.offline = threading.Event()
        server.health_count = 0
        server.flaky = threading.Event()
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        relay = Relay(sock)
        relay.routes = routes
        relay.start()
        try:
            with tempfile.TemporaryDirectory() as directory:
                run(Path(directory), server, relay)
            guard.require(not Path(directory).exists(), 'test data remains')
            guard.query(53, guard.AD)
        finally:
            relay.done.set()
            relay.join(timeout=2)
            server.shutdown()
            worker.join(timeout=2)
        guard.require(not relay.is_alive() and not worker.is_alive(), 'worker remains')
    for address in (smart.BIND, RELAY, STOCK, (guard.HOST, guard.PORT)):
        with socket.socket(type=socket.SOCK_DGRAM) as probe:
            probe.bind(address)
    for address in (smart.BIND, (guard.HOST, guard.PORT), (guard.HOST, 19882)):
        with socket.socket(type=socket.SOCK_STREAM) as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            probe.bind(address)
    print('PASS ARM64 allow, block, shared cache, filter restart, timeout, SERVFAIL, '
          'cache restart, two-probe recovery, stop and cleanup')


if __name__ == '__main__':
    main()
