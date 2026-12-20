"""Build and verify reviewed GS7 packages offline. Never execute a payload."""
import argparse
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import stat
import tarfile
import zlib


SCRIPT_LIMIT = 4096
PACKAGE_LIMIT = 4096
TAR_BYTES = 10240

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


def wire(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode('utf-8') + b'\n'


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
    raw = wire(data)
    if len(raw) > PACKAGE_LIMIT:
        raise ValueError('离线包过大')
    return raw


def ustar(entries):
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode='w', format=tarfile.USTAR_FORMAT) as archive:
        for name, data in entries:
            entry = tarfile.TarInfo(name)
            entry.size = len(data)
            entry.mode = 0o644
            entry.uid = entry.gid = entry.mtime = 0
            archive.addfile(entry, io.BytesIO(data))
    if out.tell() != TAR_BYTES:
        raise ValueError('归档长度不符合规范')
    return out.getvalue()


def compress(data):
    out = io.BytesIO()
    with gzip.GzipFile(fileobj=out, mode='wb', mtime=0, compresslevel=9) as stream:
        stream.write(data)
    if out.tell() > PACKAGE_LIMIT:
        raise ValueError('压缩包超过 4096 字节')
    return out.getvalue()


def device_tar(script, plugin_id, version):
    pack(script, plugin_id, version)  # Enforce the same local release policy.
    return ustar([('manifest.json', wire(approved(plugin_id, version))), ('memcheck.sh', script)])


def pack_tar(script, plugin_id='memcheck', version='1.0'):
    return compress(device_tar(script, plugin_id, version))


def pack_panel(data):
    if not 0 < len(data) <= PACKAGE_LIMIT:
        raise ValueError('面板长度不符合规范')
    try:
        panel = json.loads(data.decode('utf-8'))
    except RecursionError as exc:
        raise ValueError('面板嵌套过深') from exc
    if not isinstance(panel, dict) or set(panel) != {'id', 'name', 'version', 'metrics'}:
        raise ValueError('面板字段错误')
    metrics = panel['metrics']
    if (not all(isinstance(panel[k], str) for k in ('id', 'version', 'name'))
            or not re.fullmatch('[a-z][a-z0-9-]{1,30}', panel['id'])
            or panel['id'] in ('monitor', 'subnet', 'storage', 'accel', 'tools', 'memcheck')
            or not re.fullmatch(r'[0-9]{1,4}(\.[0-9]{1,4}){1,2}', panel['version'])
            or not panel['name'].strip() or len(panel['name'].encode('utf-16-le')) > 64
            or not isinstance(metrics, list) or not 1 <= len(metrics) <= 3
            or not all(m in ('ram', 'cpu', 'free') for m in metrics)
            or len(set(metrics)) != len(metrics)):
        raise ValueError('面板格式无效')
    return compress(ustar([('panel.json', data)]))


def verify_tar(raw):
    # Bound decompression, reject extra streams, and never interpret or
    # extract paths supplied by a package. Match the entire reviewed USTAR.
    if raw[:8] != b'\x1f\x8b\x08\x00\x00\x00\x00\x00':
        raise ValueError('gzip 头不符合规范')
    stream = zlib.decompressobj(31)
    try:
        data = stream.decompress(raw, TAR_BYTES + 1)
    except zlib.error as exc:
        raise ValueError('gzip 数据损坏') from exc
    if len(data) != TAR_BYTES or not stream.eof or stream.unused_data:
        raise ValueError('gzip 长度或结尾不符合规范')
    # Two 512-byte headers and one padded manifest block precede the script.
    for manifest in (REVIEWED['memcheck'], UPGRADE):
        if data[512:1024] != wire(manifest).ljust(512, b'\0'):
            continue
        script = data[1536:1536 + manifest['size']]
        if data == device_tar(script, manifest['id'], manifest['version']):
            return manifest.copy()
    raise ValueError('设备归档与已审核版本不匹配')


def verify(raw):
    """Validate untrusted bytes, returning only a copy of the local metadata."""
    if not 0 < len(raw) <= PACKAGE_LIMIT:
        raise ValueError('离线包为空或超过 4096 字节')
    if raw.startswith(b'\x1f\x8b'):
        return verify_tar(raw)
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


# P4-04 is a separate, offline-only format. The catalog and archive cannot
# supply policy. Compare canonical bytes, including field order and types.
V2_DEFAULT_PACKAGE_LIMIT = 5 * 1024 * 1024
V2_DEFAULT_TAR_LIMIT = 11 * 1024 * 1024
# Only the pinned AdGuard Home manifest can use the larger budget.
V2_PACKAGE_LIMIT = 12 * 1024 * 1024
V2_TAR_LIMIT = 33 * 1024 * 1024
V2_MANIFESTS = {
    ('memcheck', m['version']): wire({
        **m, 'schema': 2, 'permissions': ['meminfo.read'], 'uid': 65534, 'gid': 65534,
        'destination': 'memcheck.sh', 'mode': '0600', 'autostart': False,
        'requires': ['sh', 'awk', 'procfs'],
    }) for m in (REVIEWED['memcheck'], UPGRADE)
}
# A fixed offline fixture. Do not generate the approval hash from this source.
UPTIME_V1 = br"""#!/bin/sh
# GS7 Center uptime 1.0. Whole seconds since boot.
PATH=/bin:/usr/bin:/sbin:/usr/sbin
LC_ALL=C
export PATH LC_ALL
exec awk '
{
    if (NR != 1 || $0 !~ /^[0-9]+[.][0-9][0-9] [0-9]+[.][0-9][0-9]$/ ||
        length($1) > 13 || length($2) > 23) {
        bad = 1
        exit 1
    }
    seconds = substr($1, 1, length($1) - 3)
}
END {
    if (bad || NR != 1) exit 1
    printf "%s\n", seconds
}' /proc/uptime
"""
V2_MANIFESTS['uptime', '1.0'] = wire({
    'schema': 2, 'id': 'uptime', 'name': '系统运行时间', 'version': '1.0',
    'model': 'GS7', 'arch': 'aarch64', 'firmware': '3.0.0.6.102_58624',
    'kind': 'diagnostic', 'size': 418,
    'sha256': '35c2222b333e35f17c10d0d50bda953ad5e68857c67c08a6dc22c41c604dc3f1',
    'permissions': ['uptime.read'], 'uid': 48732, 'gid': 48732,
    'destination': 'uptime.sh', 'mode': '0600', 'autostart': False,
    'requires': ['sh', 'awk', 'procfs'],
})
UPTIME_V11 = br"""#!/bin/sh
# GS7 Center uptime 1.1. Whole seconds since boot.
PATH=/bin:/usr/bin:/sbin:/usr/sbin
LC_ALL=C
export PATH LC_ALL
exec awk '
function valid(text, width, a, count) {
    if (text !~ /^[0-9]+([.][0-9]+)?$/) return 0
    count = split(text, a, "[.]")
    return length(a[1]) <= width && (count == 1 || length(a[2]) <= 9)
}
{
    if (NR != 1 || NF < 1 || NF > 2 || $0 !~ /^[0-9.]+( [0-9.]+)?$/ ||
        !valid($1, 10) || (NF == 2 && !valid($2, 20))) {
        bad = 1
        exit 1
    }
    seconds = $1
    sub(/[.].*$/, "", seconds)
    sub(/^0+/, "", seconds)
}
END {
    if (bad || NR != 1) exit 1
    printf "%s\n", length(seconds) ? seconds : "0"
}' /proc/uptime
"""
V2_MANIFESTS['uptime', '1.1'] = wire({
    **json.loads(V2_MANIFESTS['uptime', '1.0']), 'version': '1.1', 'size': 679,
    'sha256': '163daaefe55acfc7cd75b2d28fcd5c3fab84b39d8282b0fed4f5fb184516c8c8',
})
V2_MANIFESTS['ddns-go', '6.18.2'] = wire({
    'schema': 2, 'id': 'ddns-go', 'name': 'DDNS-Go', 'version': '6.18.2',
    'model': 'GS7', 'arch': 'aarch64', 'firmware': '3.0.0.6.102_58624',
    'kind': 'service', 'size': 10879138,
    'sha256': '0ca6d53041c715a2af858cd448b4f77a08e2e210bfdb44f7807253f27dc1861b',
    'permissions': ['ddns.config.read', 'public-ipv4.read', 'dns-a.update'],
    'uid': 48731, 'gid': 48731, 'destination': 'ddns-go/client', 'mode': '0500',
    'autostart': False, 'requires': ['ddns-supervisor', 'ca-certificates'],
})


V2_MANIFESTS['smartdns', '48.5'] = wire({
    'schema': 2, 'id': 'smartdns', 'name': 'SmartDNS', 'version': '48.5',
    'model': 'GS7', 'arch': 'aarch64', 'firmware': '3.0.0.6.102_58624',
    'kind': 'service', 'size': 7105168,
    'sha256': 'f85887b37cb792bffd05ca55ffa4e55c48d04e1e7779220461d3af9c637497d9',
    'permissions': ['dns.loopback.listen', 'dns.loopback.query'],
    'uid': 48733, 'gid': 48733, 'autostart': False, 'requires': ['dns-supervisor'],
    'files': [
        {'destination': 'smartdns/smartdns', 'mode': '0500', 'size': 5714720,
         'sha256': 'b8e77364b5048499eaba94a79f4c0c88b147165b6be2dd6eddb90bcef0fec61f'},
        {'destination': 'smartdns/libc.so', 'mode': '0500', 'size': 937808,
         'sha256': 'dba738c9938219a7e9a6887d8a9230ef6f48312c0f49bfd6a2b92a78f45a939e'},
        {'destination': 'smartdns/libgcc_s.so.1', 'mode': '0400', 'size': 452640,
         'sha256': '75888f6711761ffb9b365b99b71d081576f168262746f3b9224fae2e1a22e139'},
    ],
})
V2_MANIFESTS['adguardhome', '1.0.2'] = wire({
    'schema': 2, 'id': 'adguardhome', 'name': 'AdGuard Home', 'version': '1.0.2',
    'model': 'GS7', 'arch': 'aarch64', 'firmware': '3.0.0.6.102_58624',
    'kind': 'service', 'size': 33620128,
    'sha256': '49f6fa9e406156c74f9f2c76e45c9a9cde05d07f69bae5d3343541e034c30a92',
    'permissions': ['dns.loopback.listen', 'dns.loopback.query', 'dns.rules.read'],
    'uid': 48734, 'gid': 48734, 'destination': 'adguardhome/AdGuardHome', 'mode': '0500',
    'autostart': False, 'requires': ['dns-supervisor'],
})

# Pin the entire upstream bundle before reading even its first tar member.
V2_UPSTREAM = {
    ('smartdns', '48.5'): {
        'compressed': 9216268, 'expanded': 19363840,
        'sha256': '29dcd8154ea8a21d33ae027bdbe4914dfda17114693fb99d7f686761c12e2bee',
        'members': ['smartdns/usr/local/lib/smartdns/' + name
                    for name in ('smartdns', 'lib/libc.so', 'lib/libgcc_s.so.1')],
    },
    ('adguardhome', '1.0.2'): {
        'compressed': 11703993, 'expanded': 33853440,
        'sha256': '811d8c8a0ef66cc2950b98b0becf62d2f065b0306d2d8b5fba4f60c763ea0835',
        'members': ['./AdGuardHome/AdGuardHome'],
    },
}


def verify_manifest_v2(raw):
    """Return only a fresh copy of an approved manifest, never parsed input."""
    for approved_bytes in V2_MANIFESTS.values():
        if raw == approved_bytes:
            return json.loads(approved_bytes)
    raise ValueError('v2 清单不符合本地审核策略')


def _v2_header(name, size):
    info = tarfile.TarInfo(name)
    info.size = size
    info.mode = 0o644
    return info.tobuf(format=tarfile.USTAR_FORMAT)


def _v2_layout(manifest):
    head = _v2_header('manifest.json', len(manifest)) + manifest
    head += bytes(-len(head) % tarfile.BLOCKSIZE)
    size = json.loads(manifest)['size']
    head += _v2_header('payload', size)
    # Round the end of the payload up to a block, include two end markers,
    # then pad to a full USTAR record.
    end = len(head) + size
    total = end + (-end % tarfile.BLOCKSIZE) + 2 * tarfile.BLOCKSIZE
    total += -total % tarfile.RECORDSIZE
    if total > V2_TAR_LIMIT:
        raise ValueError('v2 归档超过解压上限')
    return head, size, bytes(total - end)


def _v2_payload(meta, data):
    if len(data) != meta['size'] or hashlib.sha256(data).hexdigest() != meta['sha256']:
        raise ValueError('程序大小或摘要与本地审核版本不一致')


def _checked_parts(meta, payload):
    _v2_payload(meta, payload)
    offset = 0
    files = {}
    for spec in meta.get('files', [meta]):
        end = offset + spec['size']
        part = payload[offset:end]
        if 'files' in meta:
            _v2_payload(spec, part)
        path = spec['destination']
        if path in files:
            raise ValueError('重复的目标文件')
        files[path] = (int(spec['mode'], 8), part)
        offset = end
    if offset != len(payload):
        raise ValueError('载荷分段不匹配')
    return files


def _inflate(raw, limit):
    stream = zlib.decompressobj(31)
    try:
        data = stream.decompress(raw, limit + 1)
    except zlib.error as exc:
        raise ValueError('v2 压缩数据损坏') from exc
    if len(data) > limit or not stream.eof or stream.unused_data:
        raise ValueError('v2 归档超过限制或包含多余数据')
    return data


def _upstream_payload(raw, rule, meta):
    if len(raw) != rule['compressed'] or hashlib.sha256(raw).hexdigest() != rule['sha256']:
        raise ValueError('需要指定版本的上游原始压缩包')
    data = _inflate(raw, rule['expanded'])
    if len(data) != rule['expanded']:
        raise ValueError('上游包解压长度错误')
    parts = []
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:') as archive:
        entries = archive.getmembers()
        for name, spec in zip(rule['members'], meta.get('files', [meta])):
            matches = [item for item in entries if item.name == name]
            if len(matches) != 1 or matches[0].type != tarfile.REGTYPE or matches[0].size != spec['size']:
                raise ValueError('上游包缺少唯一的指定普通文件')
            parts.append(archive.extractfile(matches[0]).read())
    return b''.join(parts)


def pack_v2(payload, plugin_id, version):
    key = plugin_id, version
    manifest = V2_MANIFESTS.get(key)
    if not manifest:
        raise ValueError('未审核的 v2 插件或版本')
    meta = verify_manifest_v2(manifest)
    if key in V2_UPSTREAM:
        payload = _upstream_payload(payload, V2_UPSTREAM[key], meta)
    _checked_parts(meta, payload)
    head, _, tail = _v2_layout(manifest)
    raw = gzip.compress(head + payload + tail, compresslevel=9, mtime=0)
    limit = V2_PACKAGE_LIMIT if plugin_id == 'adguardhome' else V2_DEFAULT_PACKAGE_LIMIT
    if len(raw) > limit:
        raise ValueError('v2 压缩包过大')
    return raw


def verified_files_v2(raw):
    """Return fresh local metadata and checked destination -> (mode, bytes). No writes."""
    if not 0 < len(raw) <= V2_PACKAGE_LIMIT or raw[:8] != b'\x1f\x8b\x08\0\0\0\0\0':
        raise ValueError('v2 压缩包长度或格式错误')
    # Probe only enough bytes to identify an exact local header, never a declared size.
    layouts = [(doc, *_v2_layout(doc)) for doc in V2_MANIFESTS.values()]
    try:
        prefix = zlib.decompressobj(31).decompress(raw, max(len(h) for _, h, _, _ in layouts))
    except zlib.error as exc:
        raise ValueError('v2 压缩数据损坏') from exc
    for manifest, head, size, tail in layouts:
        if not prefix.startswith(head):
            continue
        meta = verify_manifest_v2(manifest)
        expected = len(head) + size + len(tail)
        if meta['id'] != 'adguardhome' and (len(raw) > V2_DEFAULT_PACKAGE_LIMIT
                                          or expected > V2_DEFAULT_TAR_LIMIT):
            raise ValueError('v2 归档超过默认限制')
        data = _inflate(raw, expected)
        if len(data) == expected and data.startswith(head) and data.endswith(tail):
            return meta, _checked_parts(meta, data[len(head):len(head) + size])
    raise ValueError('v2 归档与本地审核策略不符')


def verify_v2(raw):
    """Verify a complete v2 package without following any member paths."""
    return verified_files_v2(raw)[0]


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
    build = commands.add_parser('pack', help='封装已审核的脚本，输出 .tar.gz 或旧版 .gs7.json')
    build.add_argument('script', type=Path)
    build.add_argument('output', type=Path)
    build.add_argument('--id', choices=sorted(REVIEWED), default='memcheck')
    build.add_argument('--version', choices=['1.0', '1.1'], default='1.0')
    panel = commands.add_parser('pack-panel', help='封装浏览器面板到 .tar.gz')
    panel.add_argument('panel', type=Path)
    panel.add_argument('output', type=Path)
    check = commands.add_parser('verify', help='验证离线包并输出清单')
    check.add_argument('package', type=Path)
    build2 = commands.add_parser('pack-v2', help='按本地策略封装 v2 离线测试包')
    build2.add_argument('payload', type=Path, nargs='?', help='两个 DNS 服务使用上游原始压缩包，其余为程序文件。仅 uptime 1.0 和 1.1 可省略')
    build2.add_argument('output', type=Path)
    build2.add_argument('--id', required=True)
    build2.add_argument('--version', required=True)
    check2 = commands.add_parser('verify-v2', help='仅校验 v2 离线测试包，不安装')
    check2.add_argument('package', type=Path)
    args = cli.parse_args()
    try:
        if args.command == 'pack-v2':
            policy = V2_MANIFESTS.get((args.id, args.version))
            meta = verify_manifest_v2(policy)
            if args.payload is None:
                if args.id != 'uptime':
                    raise ValueError('此版本必须指定已审核的程序文件')
                payload = {'1.0': UPTIME_V1, '1.1': UPTIME_V11}[args.version]
            else:
                upstream = V2_UPSTREAM.get((args.id, args.version))
                payload = read_file(args.payload, upstream['compressed'] if upstream else meta['size'])
            raw = pack_v2(payload, args.id, args.version)
            verify_v2(raw)
        elif args.command == 'verify-v2':
            meta = verify_v2(read_file(args.package, V2_PACKAGE_LIMIT))
        elif args.command == 'pack-panel':
            data = read_file(args.panel, PACKAGE_LIMIT)
            raw = pack_panel(data)
            meta = json.loads(data)
        elif args.command == 'pack':
            encode = pack if args.output.name.endswith('.gs7.json') else pack_tar
            raw = encode(read_file(args.script, SCRIPT_LIMIT), args.id, args.version)
            meta = verify(raw)
        else:
            meta = verify(read_file(args.package, PACKAGE_LIMIT))
        if args.command in ('pack', 'pack-panel', 'pack-v2'):
            with args.output.open('xb') as out:
                out.write(raw)
    except (OSError, ValueError) as exc:
        cli.error(str(exc))
    print(json.dumps(meta, ensure_ascii=False))


if __name__ == '__main__':
    main()
