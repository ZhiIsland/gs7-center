"""Offline chain: AdGuard Home -> SmartDNS -> simulated stock DNS."""
import os
from pathlib import Path
import platform
import socket
import socketserver
import tempfile
import threading
import time
import guard
import smart


def run(root, server):
    smart.UPSTREAM = server.server_address
    guard.CONFIG = guard.CONFIG.replace('127.0.0.1:53"', f'127.0.0.1:{smart.BIND[1]}"')
    program = guard.install(root)
    rule = (guard.AD + '\n').encode()
    guard.apply_rules(program, rule, guard.sha(rule))
    cache = root / 'cache'
    cache.mkdir()
    smart.unpack(Path('/input.tar.gz'), cache)
    with smart.start(cache) as process:
        try:
            deadline = time.monotonic() + 8
            while True:
                guard.require(process.poll() is None and time.monotonic() < deadline,
                              'SmartDNS not ready')
                try:
                    guard.query(smart.BIND[1], guard.GOOD)
                    break
                except OSError:
                    time.sleep(.05)
            guard.require(server.queries == [guard.GOOD], 'cold query did not reach stock DNS')
            # exercise also checks a direct stock query after stopping the filter.
            for crash in (True, False):
                server.queries.clear()
                guard.exercise(root, server, crash=crash)
                expected = [guard.EXTRA, guard.AD, guard.GOOD] if crash else [guard.AD, guard.GOOD]
                guard.require(server.queries == expected, 'unexpected upstream queries')
                guard.require(process.poll() is None, 'filter exit stopped SmartDNS')
            process.kill()
            guard.require(process.wait(timeout=5) == -9, 'cache did not exit')
        finally:
            if process.poll() is None:
                process.kill()
    guard.query(53, guard.GOOD)


def main():
    guard.require(platform.machine() == 'aarch64' and os.geteuid() == 65534
                  and Path('/.dockerenv').exists() and socket.if_nameindex() == [(1, 'lo')],
                  'use tests/dns_pair.sh')
    os.umask(0o077)
    with socketserver.UDPServer((guard.HOST, 53), guard.Resolver) as server:
        server.queries = []
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            with tempfile.TemporaryDirectory() as directory:
                run(Path(directory), server)
            guard.query(53, guard.AD)
        finally:
            server.shutdown()
            worker.join(timeout=2)
    print('PASS ARM64 allow, block, shared cache, filter restart, direct stock DNS after exit')


if __name__ == '__main__':
    main()
