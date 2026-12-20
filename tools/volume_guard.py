"""P6 host-only model for a single, optional external plugin data directory.

The caller opens a private temporary fixture directory. All mount information
is synthetic. probe is read-only. migration_fixture writes only synthetic
memcheck data. package_fixture copies reviewed archives only within its temporary directory. Never run on a router.
An "eligible" result describes two samples only; it grants no future path access.
The single-threaded POSIX test harness owns its child and its SIGCHLD handling.
"""
from contextlib import contextmanager
from dataclasses import dataclass
import fcntl
import json
import math
import os
import re
import secrets
import signal
import stat
import tempfile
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


@contextmanager
def _walk(root_fd, parts):
    info = os.fstat(root_fd)
    if not _directory_ok(info, info.st_dev):
        raise OSError('unsafe fixture')
    # Walk reviewed components beneath pinned descriptors, without symlinks.
    current = os.dup(root_fd)
    try:
        for name, expected in parts:
            child = os.open(name, _OPEN, dir_fd=current)
            os.close(current)
            current = child
            item = os.fstat(current)
            if not _directory_ok(item, info.st_dev):
                raise OSError('unsafe directory')
            if expected is not None and item.st_ino != expected:
                raise OSError('unsafe directory')
        yield current
    finally:
        os.close(current)


def _plugin_tree(root_fd, reg):
    return _walk(root_fd, ((reg.mount, reg.mount_inode), ('gs7-plugins', None),
                           (reg.plugin, reg.plugin_inode)))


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
        with _plugin_tree(root_fd, reg):
            pass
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


_SAMPLE = 'sample.json'


def _read_sample(directory, name, limit=128, *, links=1):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_dev != os.fstat(directory).st_dev
                or info.st_uid != os.geteuid() or info.st_nlink != links
                or stat.S_IMODE(info.st_mode) != 0o600 or not 0 < info.st_size <= limit):
            raise OSError('unsafe sample')
        data = os.read(fd, info.st_size + 1)
        if len(data) != info.st_size:
            raise OSError('partial read')
        return info.st_ino, data
    finally:
        os.close(fd)


def _source(root):
    # Fixture only. memcheck has no persistent data today. Accept exactly
    # four synthetic KiB counters, never settings, logs or executable files.
    with _walk(root, (('internal', None), ('memcheck', None))) as directory:
        if os.listdir(directory) != [_SAMPLE]:
            raise OSError('unexpected source contents')
        inode, data = _read_sample(directory, _SAMPLE)
        values = json.loads(data.decode('ascii'))
        if (type(values) is not list or len(values) != 4 or not all(map(_number, values))
                or values[1] > values[0] or values[3] > values[2]):
            raise ValueError('invalid counters')
        return os.fstat(directory).st_ino, inode, data


def _copy_sample(root, dest, reg, before, resample, reserve, source):
    data = source[2]
    name = '.pending-' + secrets.token_hex(12)
    fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                 0o600, dir_fd=dest)
    published = False
    try:
        staged = os.fstat(fd)
    except OSError:
        os.close(fd)
        return 'unsafe'
    try:
        try:
            if os.write(fd, data) != len(data):
                return 'incomplete'
            os.fsync(fd)
            after = resample()
            outcome = _inspect(root, reg, before, after, len(data), reserve, False)
            if outcome != 'eligible':
                return outcome
            if _source(root) != source or _read_sample(dest, name) != (staged.st_ino, data):
                return 'changed'
            # Single-file commit. link fails atomically if any destination
            # already exists. A crash before publication leaves only a pending file.
            try:
                os.link(name, _SAMPLE, src_dir_fd=dest, dst_dir_fd=dest, follow_symlinks=False)
            except FileExistsError:
                return 'exists'
            published = True
        finally:
            try:
                if os.path.samestat(staged, os.stat(name, dir_fd=dest, follow_symlinks=False)):
                    os.unlink(name, dir_fd=dest)
            finally:
                os.close(fd)
        os.fsync(dest)
    except OSError:
        return 'uncertain' if published else 'unsafe'
    return 'committed'


@contextmanager
def migration_fixture():
    """Yield a new temporary root and a simulator. No path or device input.

    stopped and the two snapshots are synthetic. Publication demonstrates
    only a verified copy, never a runtime switch or deletion of internal data.
    """
    with tempfile.TemporaryDirectory(prefix='gs7-pool-') as folder:
        root = os.open(folder, _OPEN)

        def migrate(reg, before, resample, reserve, *, stopped):
            if root is None or not isinstance(reg, Registration) or reg.plugin != 'memcheck':
                return 'invalid'
            if stopped is not True:
                return 'busy'
            try:
                lock = os.open('.', _OPEN, dir_fd=root)
            except OSError:
                return 'unsafe'
            try:
                try:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    return 'busy'
                source = _source(root)
                outcome = _inspect(root, reg, before, before, len(source[2]), reserve, False)
                if outcome != 'eligible':
                    return outcome
                with _plugin_tree(root, reg) as dest:
                    return _copy_sample(root, dest, reg, before, resample, reserve, source)
            except (OSError, ValueError):
                return 'unsafe'
            finally:
                os.close(lock)

        try:
            yield folder, migrate
        finally:
            os.close(root)
            root = None


@dataclass(frozen=True)
class PackagePlan:
    registration: Registration
    generation: int
    version: str
    digest: str
    size: int
    reserve: int
    returning: bool


@contextmanager
def package_fixture():
    """D1/D2. Copy one verified v2 archive within a disposable tree, never activate it."""
    import hashlib
    import plugin_sdk as sdk
    from contextlib import ExitStack
    filename = 'package.tar.gz'
    # Parent keeps the pending name across worker exits. Unknown files are never reclaimed.
    pending = {}

    def archive(directory, plugin):
        _, data = _read_sample(directory, filename, sdk.V2_PACKAGE_LIMIT)
        meta = sdk.verify_v2(data)
        if meta['id'] != plugin:
            raise ValueError('插件与所选目录不匹配')
        return meta['version'], hashlib.sha256(data).hexdigest(), data

    def check(reg, first, now, size, reserve):
        if root is None:
            raise ValueError('模拟目录已关闭')
        status = _inspect(root, reg, first, now, size, reserve, False)
        if status != 'eligible':
            raise ValueError(status)

    @contextmanager
    def endpoints(reg, returning):
        with ExitStack() as stack:
            internal = stack.enter_context(_walk(root, (('internal', None), (reg.plugin, None))))
            external = stack.enter_context(_plugin_tree(root, reg))
            for directory in (internal, external):
                fcntl.flock(directory, fcntl.LOCK_EX | fcntl.LOCK_NB)
            yield (external, internal) if returning else (internal, external)

    def preview(reg, first, reserve, *, returning=False):
        check(reg, first, first, 1, 0)
        if type(returning) is not bool or not _number(reserve):
            raise ValueError('invalid')
        with endpoints(reg, returning) as (source, dest):
            version, digest, data = archive(source, reg.plugin)
            if os.listdir(dest):
                raise ValueError('目标目录不是空目录')
            required = len(data)
            if returning:
                space = os.fstatvfs(dest)
                if space.f_bavail * space.f_frsize < required + reserve:
                    raise ValueError('capacity')
            else:
                check(reg, first, first, required, reserve)
            plan = PackagePlan(reg, first.generation, version, digest, required, reserve, returning)
            pending.setdefault(plan, '.copy-' + secrets.token_hex(12))
            return plan

    def copy(plan, first, resample, *, stopped):
        if stopped is not True:
            raise ValueError('busy')
        if not isinstance(plan, PackagePlan) or plan not in pending:
            raise ValueError('缺少已确认的预览')
        reg = plan.registration
        check(reg, first, first, 1, 0)
        if first.generation != plan.generation:
            raise ValueError('预览已过期')
        with endpoints(reg, plan.returning) as (source, dest):
            version, digest, data = archive(source, reg.plugin)
            if (version, digest, len(data)) != (plan.version, plan.digest, plan.size):
                raise ValueError('内容已变化')
            name = pending[plan]
            entries = set(os.listdir(dest))
            if entries:
                if entries not in ({name}, {name, filename}):
                    raise ValueError('目标目录不是空目录')
                # A crash after link() leaves two names for the same verified file.
                info = os.stat(name, dir_fd=dest, follow_symlinks=False)
                if filename in entries and not os.path.samestat(
                        info, os.stat(filename, dir_fd=dest, follow_symlinks=False)):
                    raise ValueError('目标目录不是空目录')
                if _read_sample(dest, name, plan.size, links=len(entries))[1] != data:
                    raise ValueError('暂存内容已变化')
                check(reg, first, resample(), 1, 0 if plan.returning else plan.reserve)
                if not os.path.samestat(info, os.stat(name, dir_fd=dest, follow_symlinks=False)):
                    raise ValueError('暂存文件已替换')
                os.unlink(name, dir_fd=dest)
                if filename in entries:
                    return verify_dest(dest, plan)
            if not plan.returning:
                check(reg, first, first, plan.size, plan.reserve)
            space = os.fstatvfs(dest)
            if space.f_bavail * space.f_frsize < plan.size + plan.reserve:
                raise ValueError('capacity')
            # Opening the final name exclusively would expose incomplete bytes.
            fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                         0o600, dir_fd=dest)
            try:
                identity = os.fstat(fd)
                if os.write(fd, data) != len(data):
                    raise OSError('short copy')
                os.fsync(fd)
                now = resample()
                check(reg, first, now, 1, 0 if plan.returning else plan.reserve)
                with _walk(root, (('internal', None), (reg.plugin, None))) as current:
                    pinned = dest if plan.returning else source
                    if not os.path.samestat(os.fstat(pinned), os.fstat(current)):
                        raise ValueError('内置目录已变化')
                space = os.fstatvfs(dest)
                if space.f_bavail * space.f_frsize < plan.reserve:
                    raise ValueError('capacity')
                if (os.listdir(dest) != [name] or archive(source, reg.plugin)[1] != digest or
                        _read_sample(dest, name, plan.size) != (identity.st_ino, data)):
                    raise ValueError('复制内容已变化')
                os.link(name, filename, src_dir_fd=dest, dst_dir_fd=dest, follow_symlinks=False)
            finally:
                try:
                    if os.path.samestat(os.fstat(fd), os.stat(name, dir_fd=dest, follow_symlinks=False)):
                        os.unlink(name, dir_fd=dest)
                finally:
                    os.close(fd)
            return verify_dest(dest, plan)

    def verify_dest(dest, plan):
        try:
            os.fsync(dest)
            if archive(dest, plan.registration.plugin)[1] != plan.digest:
                return 'uncertain'
        except (OSError, ValueError):
            return 'uncertain'
        return 'verified'

    with tempfile.TemporaryDirectory(prefix='gs7-copy-') as folder:
        root = os.open(folder, _OPEN)
        try:
            yield folder, preview, copy
        finally:
            os.close(root)
            root = None
