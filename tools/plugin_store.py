"""Offline GS7 v2 transaction model. Use a dedicated private directory, never a live router."""
import argparse
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import tempfile

import plugin_sdk as sdk


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def private(path):
    s = path.lstat()
    require(s.st_uid == os.geteuid() and s.st_mode == stat.S_IFDIR | 0o700,
            '需要当前用户的独立私有目录，不能使用链接或共享目录')


def read(path, limit, mode=0o600):
    s = path.lstat()
    require(s.st_mode == stat.S_IFREG | mode and s.st_nlink == 1 and
            s.st_uid == os.geteuid() and 0 < s.st_size <= limit, '文件权限或大小异常')
    return path.read_bytes()


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write(path, data, mode):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'wb') as f:
        f.write(data)
        f.flush()
        os.fchmod(fd, mode)
        os.fsync(fd)


def manifest(plugin, version):
    raw = sdk.V2_MANIFESTS.get((plugin, version))
    require(raw is not None, '版本未经审核')
    return sdk.verify_manifest_v2(raw)


def inspect(folder, plugin, version):
    private(folder)
    meta = manifest(plugin, version)
    paths = set()
    for item in meta.get('files', [meta]):
        path = folder / item['destination']
        if path.parent != folder:
            private(path.parent)
            paths.add(path.parent)
        data = read(path, item['size'], int(item['mode'], 8))
        require(len(data) == item['size'] and hashlib.sha256(data).hexdigest() == item['sha256'],
                '程序校验失败')
        paths.add(path)
    require(set(folder.rglob('*')) == paths, '存在未审核的额外文件')


def current(home, plugin):
    index = home / 'current'
    if not os.path.lexists(index):
        return []
    rows = json.loads(read(index, 512))
    require(isinstance(rows, list) and 1 <= len(rows) <= 2, '版本记录异常')
    for row in rows:
        require(isinstance(row, list) and len(row) == 2 and all(isinstance(v, str) for v in row)
                and re.fullmatch(r'build-[a-z0-9_]{8}', row[1]), '版本目录异常')
        manifest(plugin, row[0])
        private(home / row[1])
    if len(rows) == 2:
        require(rows[0][1] != rows[1][1] and newer(rows[0][0], rows[1][0]), '回退记录异常')
    return rows


def newer(a, b):
    return tuple(map(int, a.split('.'))) > tuple(map(int, b.split('.')))


def cleanup(home, rows):
    keep = {name for _, name in rows}
    for path in home.iterdir():
        if path.name == '.next':
            require(stat.S_ISREG(path.lstat().st_mode), '暂存记录异常')
            path.unlink()
        elif re.fullmatch(r'build-[a-z0-9_]{8}', path.name) and path.name not in keep:
            private(path)
            shutil.rmtree(path)
    sync_dir(home)


@contextlib.contextmanager
def locked(root, plugin):
    require(any(key == plugin for key, _ in sdk.V2_MANIFESTS), '未知插件')
    private(root)
    home = root / plugin
    home.mkdir(mode=0o700, exist_ok=True)
    private(home)
    fd = os.open(home, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        marker = home / '.gs7-store'
        identity = ('GS7 v2 ' + plugin + '\n').encode()
        if not any(home.iterdir()):
            write(marker, identity, 0o600)
            sync_dir(home)
        require(read(marker, 64) == identity, '拒绝使用其他程序的目录')
        sync_dir(root)
        yield home
    finally:
        os.close(fd)


def transact(root, plugin, action, package=None):
    """Caller supplies a stopped plugin and reviewed archive bytes, never a command."""
    require(action in ('status', 'install', 'upgrade', 'repair', 'rollback', 'remove'), '未知操作')
    needs_package = action in ('install', 'upgrade', 'repair')
    require(needs_package == (package is not None), '请检查所选操作与安装包')
    if needs_package:
        meta, payloads = sdk.verified_files_v2(package)
        require(meta['id'] == plugin, '安装包与所选插件不符')
        version = meta['version']
    with locked(root, plugin) as home:
        rows = current(home, plugin)
        cleanup(home, rows)
        if action == 'status':
            for v, name in rows:
                inspect(home / name, plugin, v)
            return [v for v, _ in rows]
        require(bool(rows) == (action != 'install'), '插件安装状态已改变')
        if action == 'rollback':
            require(len(rows) == 2, '没有可恢复的版本')
            updated = rows[1:]
        elif action == 'remove':
            updated = []
        else:
            if action == 'upgrade':
                require(newer(version, rows[0][0]), '请使用更新的安装包')
                inspect(home / rows[0][1], plugin, rows[0][0])
            if action == 'repair':
                require(version == rows[0][0], '修复时请选择相同版本')
            require(shutil.disk_usage(home).free >= meta['size'] + 1024 * 1024, '存储空间不足')
            folder = Path(tempfile.mkdtemp(prefix='build-', dir=home))
            for name, (mode, data) in payloads.items():
                target = folder / name
                if target.parent != folder:
                    target.parent.mkdir(mode=0o700, exist_ok=True)
                write(target, data, mode)
                sync_dir(target.parent)
            sync_dir(folder)
            updated = [[version, folder.name]] + (rows[:1] if action == 'upgrade' else rows[1:])
        for v, name in updated:
            inspect(home / name, plugin, v)
        if updated:
            write(home / '.next', sdk.wire(updated), 0o600)
            sync_dir(home)
            os.replace(home / '.next', home / 'current')
        else:
            (home / 'current').unlink()
        # After publication, cleanup can be resumed from the committed index.
        sync_dir(home)
        cleanup(home, updated)
        return [v for v, _ in updated]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    parser.add_argument('plugin')
    parser.add_argument('action')
    parser.add_argument('archive', type=Path, nargs='?')
    args = parser.parse_args()
    data = None
    if args.archive:
        require(stat.S_ISREG(args.archive.lstat().st_mode), '请选择普通压缩包文件')
        with args.archive.open('rb') as stream:
            data = stream.read(sdk.V2_PACKAGE_LIMIT + 1)
    versions = transact(args.directory, args.plugin, args.action, data)
    print('当前版本', versions[0] if versions else '未安装')
    if len(versions) == 2:
        print('可恢复版本', versions[1])
