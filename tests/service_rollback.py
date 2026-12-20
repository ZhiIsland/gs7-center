"""P4-05 host-only rehearsal. Run with python3 -B tests/service_rollback.py.

The SDK and store perform real archive verification, upgrades and rollbacks.
A test-only coordinator revokes simulated consent, probes a fixed child and
requests rollback. Neither the store nor a router performs that policy today.
The synthetic packages are data only. No package code runs or opens a port.
"""
import hashlib
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import plugin_sdk as sdk
import plugin_store as store

PLUGIN = 'service-fixture'
PAYLOADS = {'1.0': b'baseline', '1.1': b'candidate'}
CONFIG = b'{"interval":300}\n'
# Launch only this constant program, with an inherited local socket. The
# baseline must still answer a health probe after a failed trial.
CHILD = r"""
import socket, sys
with socket.socket(fileno=int(sys.argv[1])) as channel:
    channel.settimeout(5)
    version = open('client', 'rb').read()
    if open('../service.json', 'rb').read() != b'{"interval":300}\n':
        sys.exit(78)
    if channel.recv(6, socket.MSG_WAITALL) != b'health':
        sys.exit(2)
    if version == b'candidate' and sys.argv[2] == 'exit':
        sys.exit(42)
    if version == b'candidate' and sys.argv[2] == 'unhealthy':
        channel.sendall(b'failed\n')
    else:
        channel.sendall(version + b'\n')
    if channel.recv(4, socket.MSG_WAITALL) != b'stop':
        sys.exit(3)
"""


class ServiceRollback(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.home = self.root / PLUGIN
        self.index = self.home / 'current'
        self.config = self.home / 'service.json'
        self.consent = self.home / 'autostart'
        manifests = {}
        for version, data in PAYLOADS.items():
            manifests[PLUGIN, version] = sdk.wire({
                'schema': 2, 'id': PLUGIN, 'version': version, 'kind': 'service',
                'autostart': False, 'destination': 'client', 'mode': '0500',
                'size': len(data), 'sha256': hashlib.sha256(data).hexdigest(),
            })
        # Scoped to this test. Never extend the production allowlist.
        catalog = patch.dict(sdk.V2_MANIFESTS, manifests)
        catalog.start()
        self.addCleanup(catalog.stop)
        self.packages = {v: sdk.pack_v2(data, PLUGIN, v) for v, data in PAYLOADS.items()}
        self.assertEqual(self.op('install', '1.0'), ['1.0'])
        store.write(self.config, CONFIG, 0o600)
        store.write(self.consent, b'old consent\n', 0o600)
        self.config_inode = self.config.stat().st_ino
        self.original = self.index.read_bytes()

    def op(self, action='status', version=None):
        return store.transact(self.root, PLUGIN, action,
                              None if version is None else self.packages[version])

    def active(self):
        return self.home / store.current(self.home, PLUGIN)[0][1]

    def probe(self, fault):
        # Verify the active build first, then distinguish a live but unhealthy
        # child from one which exited. Always reap before a version switch.
        version = self.op()[0]
        parent, child = socket.socketpair()
        with parent, child:
            parent.settimeout(3)
            proc = subprocess.Popen(
                [sys.executable, '-ISB', '-c', CHILD, str(child.fileno()), fault],
                cwd=self.active(), pass_fds=(child.fileno(),), stdin=subprocess.DEVNULL)
            try:
                child.close()
                parent.sendall(b'health')
                with parent.makefile('rb') as stream:
                    reply = stream.readline(32)
                if not reply:
                    self.assertEqual(proc.wait(timeout=3), 42)
                    return 'exited'
                self.assertIsNone(proc.poll())
                parent.sendall(b'stop')
                self.assertEqual(proc.wait(timeout=3), 0)
                if reply == b'failed\n':
                    return 'unhealthy'
                self.assertEqual(reply, PAYLOADS[version] + b'\n')
                return 'ready'
            finally:
                if proc.poll() is None:
                    proc.kill()
                proc.wait(timeout=3)

    def trial(self, fault):
        self.consent.unlink()
        self.assertEqual(self.op('upgrade', '1.1'), ['1.1', '1.0'])
        result = self.probe(fault)
        if result != 'ready':
            self.assertEqual(self.op('rollback'), ['1.0'])
        return result

    def check_settings(self):
        self.assertEqual(store.read(self.config, 128), CONFIG)
        self.assertEqual(self.config.stat().st_ino, self.config_inode)
        self.assertFalse(self.consent.exists())

    def check_recovery(self, fault, reason):
        self.assertEqual(self.trial(fault), reason)
        self.assertEqual(self.index.read_bytes(), self.original)
        self.assertEqual(list(self.home.glob('build-*')), [self.active()])
        self.assertFalse((self.home / '.next').exists())
        self.check_settings()
        # Explicit verification, not an automatic service restart.
        self.assertEqual(self.probe(fault), 'ready')
        self.check_settings()

    def test_live_but_unhealthy(self):
        self.check_recovery('unhealthy', 'unhealthy')

    def test_early_exit(self):
        self.check_recovery('exit', 'exited')

    def test_good_trial_keeps_new_version(self):
        self.assertEqual(self.trial('none'), 'ready')
        self.assertEqual(self.op(), ['1.1', '1.0'])
        self.check_settings()

    def test_insufficient_space(self):
        with patch.object(store.shutil, 'disk_usage') as space:
            space.return_value.free = 1024 * 1024 + len(PAYLOADS['1.1']) - 1
            with self.assertRaisesRegex(ValueError, '存储空间不足'):
                self.trial('none')
        self.assertEqual(self.index.read_bytes(), self.original)
        self.assertEqual(list(self.home.glob('build-*')), [self.active()])
        self.check_settings()

    def test_old_version_no_longer_approved(self):
        self.trial('none')
        before = self.index.read_bytes()
        with patch.dict(sdk.V2_MANIFESTS):
            del sdk.V2_MANIFESTS[PLUGIN, '1.0']
            with self.assertRaisesRegex(ValueError, '版本未经审核'):
                self.op('rollback')
        self.assertEqual(self.index.read_bytes(), before)
        self.assertEqual(self.op(), ['1.1', '1.0'])
        self.check_settings()

    def test_damaged_previous_build(self):
        previous = self.active() / 'client'
        self.trial('none')
        before = self.index.read_bytes()
        previous.unlink()
        store.write(previous, b'X' * len(PAYLOADS['1.0']), 0o500)
        with self.assertRaisesRegex(ValueError, '程序校验失败'):
            self.op('rollback')
        self.assertEqual(self.index.read_bytes(), before)
        self.assertEqual(store.read(self.active() / 'client', 128, 0o500), PAYLOADS['1.1'])
        self.check_settings()


if __name__ == '__main__':
    unittest.main(verbosity=2)
