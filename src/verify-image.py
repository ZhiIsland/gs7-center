import sys, pathlib, struct, zlib, hashlib, subprocess
p=pathlib.Path(sys.argv[1])
data=p.read_bytes()
print(p,len(data),hashlib.sha256(data).hexdigest())
magic,hcrc,ts,size,load,entry,dcrc=struct.unpack_from('>7I',data)
body=data[64:]
print(hex(magic),size,len(body),body[:4].hex())
assert magic==0x27051956 and size==len(body)
assert zlib.crc32(data[:4]+bytes(4)+data[8:64])==hcrc
assert zlib.crc32(body)==dcrc
print('U-Boot header and payload CRC32 OK')
assert body==p.with_suffix('.img').read_bytes()
assert body.endswith(pathlib.Path('image/tail_info').read_bytes())
def get(*args):
    return subprocess.check_output(['fdtget',str(p.with_suffix('.img')),*args]).decode().strip()
for i,name in enumerate(get('-l','/images').split()):
    node='/images/'+name
    dst='/tmp/'+str(i)
    subprocess.run(['dumpimage','-T','flat_dt','-p',str(i),'-o',dst,str(p.with_suffix('.img'))],check=True,stdout=subprocess.DEVNULL)
    part=pathlib.Path(dst).read_bytes()
    print(name,len(part),part[:4].hex())
    for sub in get('-l',node).split():
        if not sub.startswith('hash'): continue
        path=node+'/'+sub
        alg=get(path,'algo')
        expected=bytes(int(x,16) for x in get('-t','bx',path,'value').split())
        actual=struct.pack('>I',zlib.crc32(part)) if alg=='crc32' else hashlib.new(alg,part).digest()
        assert expected==actual
        print(alg,'OK')
    if part.startswith(b'hsqs'):
        subprocess.run(['unsquashfs','-s',dst],check=True)
        listing=subprocess.check_output(['unsquashfs','-l',dst]).decode(errors='replace').splitlines()
        print(len(listing),'paths')
        for line in listing:
            if line.endswith(('/busybox','/httpd','/rc','/mtkhnat.ko','/mt_wifi.ko','/mt_wifi7.ko','/mt_hwifi.ko','/cfg80211.ko','/MT7992-GS7-BE7200.bin')): print(line)
    if name=='kernel-1':
        import lzma,re
        raw=lzma.decompress(part,format=lzma.FORMAT_ALONE)
        print(re.search(rb'Linux version 5\.4\.281[^\0\n]+',raw).group().decode())
    if name=='fdt-1':
        print(subprocess.check_output(['fdtget',dst,'/','model']).decode().strip())
    if name=='rootfs-1':
        subprocess.run(['unsquashfs','-processors','4','-no-progress','-d','/tmp/root',dst],check=True)
        radio=pathlib.Path('/tmp/root/lib/firmware/MT7992-GS7-BE7200.bin').read_bytes()
        print('GS7 EEPROM template',hashlib.sha256(radio).hexdigest(),hex(radio[0x190]))
        assert hashlib.sha256(radio).hexdigest()=='fa6a25433ebcc01b67a55ccf1bb56e2e593b09fc0aaaab612f2f51b07bab7c7c'
