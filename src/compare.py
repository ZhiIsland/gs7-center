from pathlib import Path
import os,hashlib,stat
def inventory(base):
    return {str(p.relative_to(base)):(p.lstat().st_mode,os.readlink(p) if p.is_symlink() else hashlib.sha256(p.read_bytes()).digest() if p.is_file() else None) for p in Path(base).rglob('*')}
old,new=map(inventory,['/tmp/old','/tmp/root'])
changed=sorted(p for p in old.keys()|new.keys() if old.get(p)!=new.get(p))
print("Rootfs delta",changed[:10])
assert b'gs7_center.cgi' in Path('/tmp/root/usr/sbin/httpd').read_bytes()
volume='usr/sbin/gs7-volume'
assert volume not in old
assert (Path('/tmp/root')/volume).lstat().st_mode==(stat.S_IFREG|0o500)
assert (Path('/tmp/root')/volume).read_bytes()==Path('/build/gs7-volume').read_bytes()
installer='usr/sbin/gs7-ddns-install'
binary=Path('/tmp/root')/installer
assert installer not in old and binary.lstat().st_mode==(stat.S_IFREG|0o500)
assert binary.read_bytes()==Path('/build/gs7-ddns-install').read_bytes()
for dep in ('lib/ld-musl-aarch64.so.1','lib/libc.so','lib/libgcc_s.so.1','usr/lib/libcrypto.so.1.1'):
    assert (Path('/tmp/root')/dep).is_file(),dep
icons=['www/images/gs7-center/'+p.name for p in Path('/src/icons').glob('*.png')]
assert len(icons)==6
assert changed==sorted([volume,installer,'usr/sbin/httpd','www/GS7_Center.asp','www/index_style.css','www/require/modules/menuTree.js','www/images/gs7-center']+icons)
for icon in icons:
    assert (Path('/tmp/root')/icon).read_bytes()==(Path('/src/icons')/Path(icon).name).read_bytes()
p=Path('/build/center.trx').read_bytes()
assert len(p)<0x4506000
assert p[16:24]==bytes.fromhex('4808000048080000')
assert p[36:40]==b'GS7\0'
print("Bytes below linux volume size:",0x4506000-len(p))
