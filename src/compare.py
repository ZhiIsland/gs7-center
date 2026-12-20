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
for dep in ('lib/ld-musl-aarch64.so.1','lib/libc.so','lib/libgcc_s.so.1','usr/lib/libcrypto.so.1.1','usr/lib/libz.so.1','usr/sbin/curl','rom/etc/ssl/certs/ca-certificates.crt'):
    assert (Path('/tmp/root')/dep).is_file(),dep
icons=['www/images/gs7-center/'+p.name for p in Path('/src/icons').glob('*.png')]
assert len(icons)==6
uu=os.environ.get('GS7_UU','stock')
assert uu in ('stock','off')
smart='usr/sbin/gs7-smart-install'
assert smart not in old and (Path('/tmp/root')/smart).lstat().st_mode==(stat.S_IFREG|0o500)
assert (Path('/tmp/root')/smart).read_bytes()==Path('/build/gs7-smart-install').read_bytes()
service='usr/sbin/gs7-smart-service'
assert service not in old and (Path('/tmp/root')/service).lstat().st_mode==(stat.S_IFREG|0o500)
assert (Path('/tmp/root')/service).read_bytes()==Path('/build/gs7-smart-service').read_bytes()
extra=[]
if uu=='off':
    removed=['www/UUAccelerator.asp','www/images/UU_Logo_RGB.svg','www/images/New_ui/icon_UU.png']
    revised=['sbin/rc','usr/sbin/ntp','www/GameDashboard.asp','www/state.js','www/css/triLvGameAcceleration.css']
    assert sorted(old.keys()-new.keys())==sorted(removed)
    for path in revised+['www/require/modules/menuTree.js','www/index_style.css']:
        assert old[path][0]==new[path][0] and stat.S_ISREG(new[path][0]),path
        staged=Path('/build')/('off-'+Path(path).name if path in revised[:2] else Path(path).name)
        assert (Path('/tmp/root')/path).read_bytes()==staged.read_bytes(),path
    extra=removed+revised
assert changed==sorted([volume,installer,smart,service,'usr/sbin/httpd','www/GS7_Center.asp','www/index_style.css','www/require/modules/menuTree.js','www/images/gs7-center']+icons+extra)
for icon in icons:
    assert (Path('/tmp/root')/icon).read_bytes()==(Path('/src/icons')/Path(icon).name).read_bytes()
p=Path('/build/center.trx').read_bytes()
assert len(p)<0x4506000
assert p[16:24]==bytes.fromhex('4808000048080000')
assert p[36:40]==b'GS7\0'
print("Bytes below linux volume size:",0x4506000-len(p))
