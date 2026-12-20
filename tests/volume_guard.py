"""Host-only P6 simulation. No mount table, router or physical drive access."""
from dataclasses import replace
from pathlib import Path
import os
import sys
import tempfile
import time


sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'tools'))
from volume_guard import Registration, Snapshot, probe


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
