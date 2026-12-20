"""Exercise offline package transactions with private fixtures, never run plugin code."""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import plugin_sdk as sdk
import plugin_store as store

A = sdk.pack_v2((ROOT / 'docs/plugins/memcheck.sh').read_bytes(), 'memcheck', '1.0')
B = sdk.pack_v2((ROOT / 'docs/plugins/memcheck-1.1.sh').read_bytes(), 'memcheck', '1.1')
U = sdk.pack_v2(sdk.UPTIME_V1, 'uptime', '1.0')
U11 = sdk.pack_v2(sdk.UPTIME_V11, 'uptime', '1.1')


class Transactions(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.home = self.root / 'memcheck'

    def op(self, action='status', data=None, plugin='memcheck'):
        return store.transact(self.root, plugin, action, data)

    def test_lifecycle(self):
        self.assertEqual(self.op('install', A), ['1.0'])
        self.assertEqual(self.op('install', U, 'uptime'), ['1.0'])
        for action, package in [('install', B), ('upgrade', U), ('upgrade', A),
                                ('upgrade', B[:-1]), ('repair', B), ('rollback', None)]:
            with self.assertRaises(ValueError):
                self.op(action, package)
            self.assertEqual(self.op(), ['1.0'])
        self.assertEqual(self.op('upgrade', B), ['1.1', '1.0'])
        path = self.home / json.loads((self.home / 'current').read_bytes())[0][1] / 'memcheck.sh'
        path.write_bytes(b'x' * 853)
        with self.assertRaises(ValueError):
            self.op()
        self.assertEqual(self.op('repair', B), ['1.1', '1.0'])
        self.assertEqual(self.op('rollback'), ['1.0'])
        self.assertEqual(self.op('remove'), [])
        self.assertFalse(list(self.home.glob('build-*')))
        self.assertEqual(self.op(plugin='uptime'), ['1.0'])

    def test_uptime_lifecycle(self):
        self.op('install', A)
        home = self.root/'uptime'

        def act(action, data=None):
            return self.op(action, data, 'uptime')

        self.assertEqual(act('install', U), ['1.0'])
        with patch('plugin_store.os.replace', side_effect=OSError('interrupted switch')):
            with self.assertRaises(OSError):
                act('upgrade', U11)
        self.assertEqual(act('status'), ['1.0'])
        self.assertEqual(act('upgrade', U11), ['1.1', '1.0'])
        current = json.loads((home/'current').read_bytes())
        active = home/current[0][1]/'uptime.sh'
        active.write_bytes(b'X' + sdk.UPTIME_V11[1:])
        for wrong in (U, A, B, U11[:-1]):
            with self.assertRaises(ValueError):
                act('repair', wrong)
        self.assertEqual(act('repair', U11), ['1.1', '1.0'])
        self.assertEqual(act('rollback'), ['1.0'])
        previous = json.loads((home/'current').read_bytes())
        self.assertEqual((home/previous[0][1]/'uptime.sh').read_bytes(), sdk.UPTIME_V1)
        self.assertEqual(act('remove'), [])
        self.assertEqual(self.op(), ['1.0'])

    def test_interruption(self):
        self.op('install', A)
        for point in ('write', 'os.replace'):
            with patch('plugin_store.' + point, side_effect=OSError('storage error')):
                with self.assertRaises(OSError):
                    self.op('upgrade', B)
            self.assertEqual(self.op(), ['1.0'])
            self.assertEqual(len(list(self.home.glob('build-*'))), 1)
        replace = os.replace

        def crash(*args):
            replace(*args)
            raise OSError('lost response after publication')

        with patch('plugin_store.os.replace', side_effect=crash):
            with self.assertRaises(OSError):
                self.op('upgrade', B)
        self.assertEqual(self.op(), ['1.1', '1.0'])
        self.assertEqual(self.op('rollback'), ['1.0'])

    def test_limits(self):
        with store.locked(self.root, 'memcheck'):
            with self.assertRaises(BlockingIOError):
                self.op('install', A)
            self.op('install', U, 'uptime')
        with patch('plugin_store.shutil.disk_usage') as space:
            space.return_value.free = 0
            with self.assertRaises(ValueError):
                self.op('install', A)
        self.assertEqual(self.op(), [])
        with self.assertRaises(ValueError):
            self.op(plugin='../bad')

    def test_foreign_directory(self):
        other = self.root / 'private'
        other.mkdir(mode=0o700)
        self.home.symlink_to(other)
        with self.assertRaises(ValueError):
            self.op('install', A)
        self.home.unlink()
        self.home.mkdir(mode=0o700)
        unrelated = self.home / 'build-abcdefgh'
        unrelated.mkdir(mode=0o700)
        with self.assertRaises(OSError):
            self.op()
        self.assertTrue(unrelated.exists())

    def test_rollback_damage(self):
        self.op('install', A)
        self.op('upgrade', B)
        rows = json.loads((self.home / 'current').read_bytes())
        path = self.home / rows[1][1] / 'memcheck.sh'
        path.unlink()
        path.symlink_to(self.home / rows[0][1] / 'memcheck.sh')
        with self.assertRaises(ValueError):
            self.op('rollback')
        self.assertEqual(json.loads((self.home / 'current').read_bytes()), rows)
        self.assertEqual(self.op('remove'), [])

    def test_dns_if_present(self):
        for name, version, source in [('smartdns', '48.5', 'smartdns.tar.gz'),
                                      ('adguardhome', '1.0.2', 'upstream.tgz')]:
            path = ROOT / 'plugins' / name / '.local' / source
            if not path.exists():
                self.skipTest('local upstream bundles unavailable')
            pkg = sdk.pack_v2(path.read_bytes(), name, version)
            self.assertEqual(self.op('install', pkg, name), [version])
            self.assertEqual(self.op(plugin=name), [version])
            self.assertEqual(self.op('remove', None, name), [])


if __name__ == '__main__':
    unittest.main()
