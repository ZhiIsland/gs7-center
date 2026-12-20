"""Host-only P6 simulation. No mount table, router or physical drive access."""
from dataclasses import replace
from pathlib import Path
import os
import sys
import tempfile
import time
from unittest.mock import patch


sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'tools'))
from volume_guard import Registration, Snapshot, migration_fixture, probe


def test(root, fd):
    mount = root / 'volume-a'
    container = mount / 'gs7-plugins'
    plugin = container / 'demo'
    plugin.mkdir(mode=0o700, parents=True)
    reg = Registration('registered-01', mount.name, 'device-A', plugin.name,
                       mount.stat().st_ino, plugin.stat().st_ino)
    snap = Snapshot(reg.volume_id, reg.mount, reg.device, 1, True, 1024)

    def check(before=snap, after=snap, registration=reg, required=900, reserve=124, **kwargs):
        return probe(fd, registration, before, after, required, reserve, **kwargs)

    assert check() == 'eligible'  # exact capacity threshold
    assert check(None, None) == 'absent'
    assert check(after=None) == 'absent'
    for change, reason in [
        ({'mount': 'volume-a2'}, 'mismatch'),
        ({'mount': 'volume-a/demo'}, 'mismatch'),
        ({'volume_id': 'other'}, 'mismatch'),
        ({'device': 'device-B'}, 'mismatch'),
        ({'writable': False}, 'readonly'),
        ({'available': 1023}, 'capacity'),
        ({'available': -1}, 'invalid'),
        ({'writable': 1}, 'invalid'),
        ({'generation': False}, 'invalid')
    ]:
        other = replace(snap, **change)
        assert check(before=other) == reason
        assert check(after=other) == reason
    assert check(after=replace(snap, generation=2)) == 'mismatch'
    for invalid in ('..', '../outside', '/absolute', 'a/b', '.', '', 'x\x00y'):
        for field in ('mount', 'plugin'):
            assert check(registration=replace(reg, **{field: invalid})) == 'invalid'
    for invalid in (-1, 0, True, 1.5, 2**63):
        assert check(required=invalid) == 'invalid'
    assert check(reserve=-1) == 'invalid'
    assert check(timeout=float('nan')) == 'invalid'

    for item in (plugin, container, mount):
        held = item.with_name('held')
        item.rename(held)
        assert check() == 'unsafe' and not item.exists()
        item.symlink_to(held.name, target_is_directory=True)
        assert check() == 'unsafe'
        item.unlink()
        held.rename(item)
        item.chmod(0o500)
        assert check() == 'unsafe'
        item.chmod(0o777)
        assert check() == 'unsafe'
        item.chmod(0o700)
        assert check() == 'eligible'

    # A different directory tree at the same path, even with a stale "good"
    # snapshot, must not become an automatic fallback destination.
    for item in (plugin, mount):
        held = item.with_name('held')
        item.rename(held)
        plugin.mkdir(parents=True)
        assert check() == 'unsafe' and not list(plugin.iterdir())
        plugin.rmdir()
        if item == mount:
            container.rmdir()
            mount.rmdir()
        held.rename(item)

    start = time.monotonic()
    assert check(simulate_stall=True, timeout=0.08) == 'timeout'
    assert time.monotonic() - start < 1.5
    assert check() == 'eligible'
    try:
        os.waitpid(-1, os.WNOHANG)
    except ChildProcessError:
        pass
    else:
        raise AssertionError('probe child still running or unreaped')
    assert set(root.rglob('*')) == {mount, container, plugin}


with tempfile.TemporaryDirectory() as folder:
    fixture = os.open(folder, os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY)
    try:
        test(Path(folder), fixture)
    finally:
        os.close(fixture)
print('PASS P6 temporary directory and synthetic snapshots: identity, exact mount, '
      'capacity, read-only, unplug/remount, links, replacement, timeout and cleanup')


def test_migration(folder, migrate):
    root = Path(folder)
    src = root / 'internal' / 'memcheck' / 'sample.json'
    src.parent.mkdir(parents=True)
    data = b'[1024,512,256,0]'
    src.write_bytes(data)
    src.chmod(0o600)
    mount = root / 'volume-a'
    plugin = mount / 'gs7-plugins' / 'memcheck'
    plugin.mkdir(parents=True)
    target = plugin / src.name
    reg = Registration('registered-01', mount.name, 'device-A', plugin.name,
                       mount.stat().st_ino, plugin.stat().st_ino)
    snap = Snapshot(reg.volume_id, reg.mount, reg.device, 1, True, len(data) + 128)

    def check(after=lambda: snap, before=snap, registration=reg, stopped=True):
        return migrate(registration, before, after, 128, stopped=stopped)

    assert check(stopped=False) == 'busy'
    for name in ('demo', 'ddns-go', '../memcheck'):
        assert check(registration=replace(reg, plugin=name)) == 'invalid'
    for other, reason in [(None, 'absent'), (replace(snap, generation=2), 'mismatch'),
                          (replace(snap, device='other'), 'mismatch'),
                          (replace(snap, writable=False), 'readonly'),
                          (replace(snap, available=snap.available - 1), 'capacity')]:
        if other is None or other.generation == 1:
            assert check(before=other) == reason
        assert check(lambda: other) == reason
        assert not list(plugin.iterdir()) and src.read_bytes() == data

    extra = src.with_name('service.json')
    extra.write_bytes(b'{}')
    assert check() == 'unsafe'
    extra.unlink()
    for malformed in (b'{}', b'[1,2,0,0]', b'[1,true,0,0]', b'["text",1,0,0]', b'X' * 129):
        src.write_bytes(malformed)
        assert check() == 'unsafe'
    src.write_bytes(data)
    held = root / 'held'
    src.rename(held)
    src.symlink_to(held)
    assert check() == 'unsafe'
    src.unlink()
    os.link(held, src)
    assert check() == 'unsafe'
    held.unlink()
    target.symlink_to(src)
    assert check() == 'exists' and target.is_symlink()
    target.unlink()

    def concurrent():
        assert check() == 'busy'
        return None

    assert check(concurrent) == 'absent'

    def swap():
        plugin.rename(held)
        plugin.mkdir()
        return snap

    assert check(swap) == 'unsafe' and not list(plugin.iterdir()) and not list(held.iterdir())
    plugin.rmdir()
    held.rename(plugin)

    def corrupt():
        pending, = plugin.glob('.pending-*')
        pending.write_bytes(b'[1024,511,256,0]')
        return snap

    assert check(corrupt) == 'changed'

    def edit():
        src.write_bytes(b'[1024,511,256,0]')
        return snap

    assert check(edit) == 'changed'
    src.write_bytes(data)

    def race():
        target.write_bytes(b'existing')
        return snap

    assert check(race) == 'exists' and target.read_bytes() == b'existing'
    target.unlink()
    with patch('volume_guard.os.write', return_value=1):
        assert check() == 'incomplete'
    with patch('volume_guard.os.fsync', side_effect=OSError):
        assert check() == 'unsafe'
    assert not list(plugin.iterdir()) and src.read_bytes() == data

    # Exit after the copy was synced but before publication. Pending files
    # are never treated as complete or overwritten on a subsequent attempt.
    pid = os.fork()
    if not pid:
        try:
            check(lambda: os._exit(37))
        finally:
            os._exit(1)
    assert os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]) == 37
    pending, = plugin.glob('.pending-*')
    assert pending.read_bytes() == data and not target.exists() and src.read_bytes() == data
    assert check() == 'committed'
    assert target.read_bytes() == src.read_bytes() == pending.read_bytes() == data
    assert not target.samefile(src) and not target.samefile(pending)
    assert check() == 'exists'
    target.unlink()
    with patch('volume_guard.os.fsync', side_effect=[None, OSError]):
        assert check() == 'uncertain'
    assert target.read_bytes() == src.read_bytes() == data
    assert check() == 'exists'


with migration_fixture() as (folder, migrate):
    test_migration(folder, migrate)
assert not Path(folder).exists()
print('PASS P6-08 synthetic memcheck sample: scope, identity, reserve, links, copy verification, '
      'interrupted publication, retry, no overwrite and source retention')
