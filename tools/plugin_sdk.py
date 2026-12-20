"""Build and verify GS7 diagnostic envelopes offline. Never execute a payload."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import stat


SCRIPT_LIMIT = 4096
PACKAGE_LIMIT = 4096

# Local release policy. Never extend it from a manifest or the market.
# Field order is part of the wire format shared with the browser.
REVIEWED = {
    'memcheck': {
        'schema': 1,
        'id': 'memcheck',
        'name': '内存诊断',
        'version': '1.0',
        'model': 'GS7',
        'arch': 'aarch64',
        'firmware': '3.0.0.6.102_58624',
        'kind': 'diagnostic',
        'size': 634,
        'sha256': 'd3a771363778d761c7aa42314a3009420bc851a63c51c214c8b9e3bd0b82b100',
    },
}


UPGRADE = dict(REVIEWED['memcheck'], version='1.1', size=853,
               sha256='737a4a9506cd3513fbbf94cd7868315fb6f3218aa47e9d14a33b6ecb0edf0d72')


def approved(plugin_id, version):
    if plugin_id == 'memcheck' and version == '1.1':
        return UPGRADE
    return REVIEWED.get(plugin_id) if version == '1.0' else None


def pack(script, plugin_id='memcheck', version='1.0'):
    """Produce the one canonical UTF-8 representation for a reviewed script."""
    manifest = approved(plugin_id, version)
    if not manifest:
        raise ValueError('未审核的插件 ID')
    if not 0 < len(script) <= SCRIPT_LIMIT or len(script) != manifest['size']:
        raise ValueError('脚本长度不符合已审核版本')
    if hashlib.sha256(script).hexdigest() != manifest['sha256']:
        raise ValueError('脚本与已审核版本不一致')
    data = {'manifest': manifest, 'script': script.decode('utf-8')}
    raw = json.dumps(data, ensure_ascii=False, separators=(',', ':')).encode('utf-8') + b'\n'
    if len(raw) > PACKAGE_LIMIT:
        raise ValueError('离线包过大')
    return raw


def verify(raw):
    """Validate untrusted bytes, returning only a copy of the local metadata."""
    if not 0 < len(raw) <= PACKAGE_LIMIT:
        raise ValueError('离线包为空或超过 4096 字节')
    try:
        obj = json.loads(raw.decode('utf-8'))
    except (RecursionError, ValueError) as exc:
        raise ValueError('需要 UTF-8 JSON 离线包') from exc
    if not isinstance(obj, dict) or set(obj) != {'manifest', 'script'}:
        raise ValueError('离线包字段错误')
    manifest, script = obj['manifest'], obj['script']
    if not isinstance(manifest, dict) or not isinstance(script, str):
        raise ValueError('清单或脚本类型错误')
    plugin_id = manifest.get('id')
    version = manifest.get('version')
    if not isinstance(plugin_id, str) or approved(plugin_id, version) != manifest:
        raise ValueError('清单与已审核的插件、目标平台或版本不匹配')
    # Rebuild from trusted fields, not the parser's input dictionary. This
    # also rejects duplicate keys and type aliases such as true instead of 1.
    if pack(script.encode('utf-8'), plugin_id, version) != raw:
        raise ValueError('非规范 JSON，请检查重复键、字段顺序和换行')
    return approved(plugin_id, version).copy()


def read_file(path, limit):
    # No implicit archive extraction, remote fetch, device or FIFO reads.
    if not stat.S_ISREG(path.lstat().st_mode):
        raise ValueError('输入必须是普通文件')
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0)
    with os.fdopen(os.open(path, flags), 'rb') as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > limit:
            raise ValueError('输入类型错误或超过大小限制')
        return file.read(limit + 1)


def main():
    cli = argparse.ArgumentParser(description='GS7 设备插件离线打包和校验')
    commands = cli.add_subparsers(dest='command', required=True)
    build = commands.add_parser('pack', help='封装已审核的原始脚本')
    build.add_argument('script', type=Path)
    build.add_argument('output', type=Path)
    build.add_argument('--id', choices=sorted(REVIEWED), default='memcheck')
    build.add_argument('--version', choices=['1.0', '1.1'], default='1.0')
    check = commands.add_parser('verify', help='验证离线包并输出清单')
    check.add_argument('package', type=Path)
    args = cli.parse_args()
    try:
        if args.command == 'pack':
            raw = pack(read_file(args.script, SCRIPT_LIMIT), args.id, args.version)
            meta = verify(raw)
            with args.output.open('xb') as out:
                out.write(raw)
        else:
            meta = verify(read_file(args.package, PACKAGE_LIMIT))
    except (OSError, ValueError) as exc:
        cli.error(str(exc))
    print(json.dumps(meta, ensure_ascii=False))


if __name__ == '__main__':
    main()
