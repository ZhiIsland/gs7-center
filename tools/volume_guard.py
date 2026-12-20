"""P6 host-only model for a single, optional external plugin data directory.

The caller opens a private temporary fixture directory. All mount information
is synthetic. This module neither discovers volumes nor creates or writes files.
An "eligible" result describes two samples only; it grants no future path access.
The single-threaded POSIX test harness owns its child and its SIGCHLD handling.
"""
from dataclasses import dataclass
import math
import os
import re
import signal
import stat
import time
from typing import Optional


@dataclass(frozen=True)
class Registration:
    volume_id: str
    mount: str             # One exact component below the temporary root.
    device: str            # Synthetic device identifier, not a host device path.
    plugin: str
    mount_inode: int       # Fixture identity, not a production volume identifier.
    plugin_inode: int


@dataclass(frozen=True)
class Snapshot:
    volume_id: str
    mount: str
    device: str
    generation: int        # Changes on simulated unmount/remount.
    writable: bool
    available: int         # Bytes, supplied by the fixture.


_OUTCOMES = ('unavailable', 'eligible', 'absent', 'mismatch', 'readonly',
             'capacity', 'unsafe', 'invalid')
_OPEN = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_NONBLOCK


def _number(value, minimum=0):
    return type(value) is int and minimum <= value < 2**63


def _component(value):
    return type(value) is str and re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}', value)


def _directory_ok(info, device):
    return (stat.S_ISDIR(info.st_mode) and info.st_dev == device
            and info.st_uid == os.geteuid() and info.st_mode & 0o722 == 0o700)


def _check_tree(root_fd, registration):
    info = os.fstat(root_fd)
    if not _directory_ok(info, info.st_dev):
        return False
    # Never resolve a path supplied by a snapshot. Walk reviewed components
    # beneath pinned descriptors, disallowing symlinks at every level.
    parts = ((registration.mount, registration.mount_inode),
             ('gs7-plugins', None), (registration.plugin, registration.plugin_inode))
    current = os.dup(root_fd)
    try:
        for name, expected in parts:
            child = os.open(name, _OPEN, dir_fd=current)
            os.close(current)
            current = child
            item = os.fstat(current)
            if not _directory_ok(item, info.st_dev):
                return False
            if expected is not None and item.st_ino != expected:
                return False
        return True
    finally:
        os.close(current)


def _inspect(root_fd, reg, before, after, required, reserve, stall):
    if not (isinstance(reg, Registration) and
            all(_component(v) for v in (reg.mount, reg.plugin, reg.device, reg.volume_id))
            and _number(reg.mount_inode, 1) and _number(reg.plugin_inode, 1)
            and _number(required, 1) and _number(reserve)):
        return 'invalid'
    for snapshot in (before, after):
        if snapshot is None:
            return 'absent'
        if not (isinstance(snapshot, Snapshot) and _number(snapshot.generation, 1)
                and _number(snapshot.available) and type(snapshot.writable) is bool):
            return 'invalid'
        if ((snapshot.volume_id, snapshot.mount, snapshot.device) !=
                (reg.volume_id, reg.mount, reg.device) or snapshot.generation != before.generation):
            return 'mismatch'
        if not snapshot.writable:
            return 'readonly'
        if snapshot.available < required + reserve:
            return 'capacity'
        if stall:
            time.sleep(5)  # Synthetic blocked probe. Never attempt actual device I/O.
        if not _check_tree(root_fd, reg):
            return 'unsafe'
    return 'eligible'


def _wait(pid, deadline):
    while True:
        child, status = os.waitpid(pid, os.WNOHANG)
        if child:
            return status
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return None
        time.sleep(min(remaining, 0.005))


def probe(root_fd: int, registration: Registration, before: Optional[Snapshot],
          after: Optional[Snapshot], required: int, reserve: int, *,
          timeout=1.0, simulate_stall=False):
    """Check a temporary fixture only. No mount command or fallback destination."""
    if (type(timeout) not in (int, float) or not 0 < timeout <= 2 or
            not math.isfinite(timeout) or not _number(root_fd)):
        return 'invalid'
    deadline = time.monotonic() + timeout
    try:
        pid = os.fork()
    except OSError:
        return 'unavailable'
    if pid == 0:
        outcome = 'unavailable'
        try:
            outcome = _inspect(root_fd, registration, before, after,
                               required, reserve, simulate_stall)
        except OSError:
            outcome = 'unsafe'
        finally:
            os._exit(_OUTCOMES.index(outcome))
    status = _wait(pid, deadline)
    if status is None:
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        # Bounded cleanup only. Real uninterruptible I/O would require a
        # supervisor for later reaping; this fixture only simulates sleep.
        _wait(pid, time.monotonic() + 0.1)
        return 'timeout'
    code = os.waitstatus_to_exitcode(status)
    return _OUTCOMES[code] if 0 <= code < len(_OUTCOMES) else 'unavailable'
