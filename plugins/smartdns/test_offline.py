"""Exercise real SmartDNS in a private ARM64 network namespace."""
import errno
import os
from pathlib import Path
import platform
import socket
import struct
import tempfile
import threading
import time

from prototype import BIND, UPSTREAM, start, unpack

DOMAIN = b'\x03gs7\x04test\x00'
ANSWERS = {1: socket.inet_pton(socket.AF_INET, '192.0.2.42'),
           28: socket.inet_pton(socket.AF_INET6, '2001:db8::42')}


def serve(sock, stop, counts):
    sock.settimeout(0.1)
    while not stop.is_set():
        try:
            data, peer = sock.recvfrom(4096)
        except socket.timeout:
            continue
        end = 12 + len(DOMAIN)
        if data[12:end].lower() != DOMAIN or len(data) < end + 4:
            continue
        kind, cls = struct.unpack_from('!HH', data, end)
        if cls != 1 or kind not in ANSWERS:
            continue
        ip = ANSWERS[kind]
        counts[kind] += 1
        header = data[:2] + struct.pack('!5H', 0x8180, 1, 1, 0, 0)
        record = struct.pack('!HHHIH', 0xc00c, kind, 1, 120, len(ip)) + ip
        sock.sendto(header + data[12:end+4] + record, peer)


def query(kind, tcp=False):
    question = DOMAIN + struct.pack('!HH', kind, 1)
    packet = struct.pack('!6H', 2137, 0x100, 1, 0, 0, 0) + question
    with socket.socket(type=socket.SOCK_STREAM if tcp else socket.SOCK_DGRAM) as client:
        client.settimeout(2)
        client.connect(BIND)
        if tcp:
            client.sendall(struct.pack('!H', len(packet)) + packet)
            with client.makefile('rb') as stream:
                length, = struct.unpack('!H', stream.read(2))
                reply = stream.read(length)
                assert len(reply) == length
        else:
            client.sendall(packet)
            reply = client.recv(4096)
    ident, flags, questions, answers = struct.unpack_from('!4H', reply)
    assert (ident, flags & 0x820f, questions, answers) == (2137, 0x8000, 1, 1)
    offset = 12 + len(question)
    assert reply[12:offset] == question
    name, rr, cls, ttl, length = struct.unpack_from('!HHHIH', reply, offset)
    assert (name, rr, cls, length) == (0xc00c, kind, 1, len(ANSWERS[kind]))
    assert ttl > 0 and reply[offset+12:offset+12+length] == ANSWERS[kind]


def run(directory, counts, crash):
    process = start(directory)
    try:
        for _ in range(60):
            assert process.poll() is None, 'SmartDNS 启动失败'
            try:
                with socket.create_connection(BIND, timeout=0.2):
                    break
            except OSError:
                time.sleep(0.05)
        else:
            raise TimeoutError('SmartDNS 未能启动')
        for kind in ANSWERS:
            initial = counts[kind]
            query(kind)
            assert counts[kind] == initial + 1
            query(kind, tcp=True)
            assert counts[kind] == initial + 1, '缓存未命中'
        print('PASS A/AAAA UDP -> TCP cache', counts, flush=True)
        print(next(line for line in Path(f'/proc/{process.pid}/status').read_text().splitlines()
                   if line.startswith('VmRSS:')), flush=True)
        if crash:
            process.kill()
            assert process.wait(timeout=3) == -9
        else:
            process.terminate()
            assert process.wait(timeout=3) == 0
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
    for protocol in (socket.SOCK_DGRAM, socket.SOCK_STREAM):
        with socket.socket(type=protocol) as check:
            check.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            check.bind(BIND)


def check_conflicts(directory):
    for protocol in (socket.SOCK_DGRAM, socket.SOCK_STREAM):
        with socket.socket(type=protocol) as other:
            other.bind(BIND)
            if protocol == socket.SOCK_STREAM:
                other.listen()
            try:
                unexpected = start(directory)
            except OSError as error:
                assert error.errno == errno.EADDRINUSE
            else:
                unexpected.kill()
                unexpected.wait()
                raise AssertionError('未拒绝端口冲突')
            assert not (directory / 'smartdns.conf').exists()
            assert other.getsockname() == BIND
    print('PASS UDP and TCP conflicts rejected before start')


def main():
    if (not __debug__ or os.getuid() != 65534 or platform.machine() != 'aarch64'
            or socket.if_nameindex() != [(1, 'lo')]):
        raise SystemExit('仅在指定的断网 ARM64 非特权容器内运行')
    with tempfile.TemporaryDirectory() as tmp, socket.socket(type=socket.SOCK_DGRAM) as fake:
        directory = Path(tmp)
        broken = directory / 'broken.tar.gz'
        broken.write_bytes(b'bad')
        try:
            unpack(broken, directory)
        except ValueError:
            assert not (directory / 'smartdns').exists()
        else:
            raise AssertionError('损坏包未被拒绝')
        unpack(Path('/input.tar.gz'), directory)
        check_conflicts(directory)
        fake.bind(UPSTREAM)
        stop = threading.Event()
        counts = {1: 0, 28: 0}
        worker = threading.Thread(target=serve, args=(fake, stop, counts))
        worker.start()
        try:
            run(directory, counts, crash=True)
            run(directory, counts, crash=False)
        finally:
            stop.set()
            worker.join()
        print('PASS damaged archive rejection, crash, manual restart, clean shutdown, port release')


if __name__ == '__main__':
    main()
