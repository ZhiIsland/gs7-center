import os,sys,tempfile,json,subprocess,pathlib
def execute(op):
 return json.loads(subprocess.check_output(['./api',op],cwd=root,timeout=10))
with tempfile.TemporaryDirectory() as root:
 subprocess.run(['cc','-Wall','-Werror','tests/api.c','-o',root+'/api']+([] if sys.platform=='darwin' else ['-lcrypto']),check=True)
 path=pathlib.Path(root)/'config'/'state'
 r=execute('status')
 assert r['ok'] and sum(r['enabled'].values())==5 and not path.exists()
 client_size=10879138
 unit=os.statvfs(root).f_frsize
 required=(((client_size+unit-1)//unit+(4096*1024+unit-1)//unit)*unit+1023)//1024
 ddns=r['ddnsGo']
 assert ddns['state']=='absent' and not path.parent.exists()
 assert ddns['requiredKiB']==required and type(ddns['freeKiB']) is int and ddns['freeKiB']>=0
 assert r['trafficAvailable'] is True and isinstance(execute('traffic')['traffic'],list)
 assert execute('off:monitor')['enabled']['monitor']==0
 assert execute('traffic')=={'ok':False}
 assert 'trafficAvailable' not in execute('status')
 assert execute('on:monitor')['trafficAvailable'] is True
 assert execute('off:storage')['enabled']['storage']==0
 def snapshot():
  device=execute('status')
  assert 'jffs' not in device and device['ddnsGo']['requiredKiB']==required
  return device['ddnsGo']['state']
 plugin=path.parent/'ddns-go'
 client=plugin/'client'
 assert snapshot()=='absent' and not plugin.exists()
 plugin.symlink_to('..')
 assert snapshot()=='invalid'
 plugin.unlink()
 plugin.mkdir(mode=0o700)
 assert snapshot()=='absent'
 client.symlink_to('../state')
 assert snapshot()=='invalid'
 client.unlink()
 os.mkfifo(client,0o500)
 assert snapshot()=='invalid'
 client.unlink()
 with client.open('wb') as file:
  file.truncate(client_size-1)
 client.chmod(0o500)
 assert snapshot()=='invalid'
 client.chmod(0o600)
 os.truncate(client,client_size)
 assert snapshot()=='invalid'
 client.chmod(0o500)
 # An all-zero sparse file deliberately passes metadata checks only.
 assert snapshot()=='present'
 os.link(client,plugin/'alias')
 assert snapshot()=='invalid'
 (plugin/'alias').unlink()
 plugin.chmod(0o755)
 assert snapshot()=='invalid'
 plugin.chmod(0o700)
 assert snapshot()=='present'
 client.unlink()
 plugin.rmdir()
 assert snapshot()=='absent'
 for op in ('install:ddns-go','remove:ddns-go','run:ddns-go','on:ddns-go'):
  assert not execute(op)['ok']
 print('PASS read-only DDNS metadata, rounded storage, unsafe links, modes, types and unsupported actions')
 assert 'usb' not in execute('status')
 assert (path.stat().st_mode&0o777)==0o600
 tm=path.stat().st_mtime_ns
 assert execute('off:storage')['ok'] and tm==path.stat().st_mtime_ns
 for bad in ['on:unknown','off:','off:storage\n','bad','a'*40,'on:tools=1']:
  assert not execute(bad)['ok']
 r=execute('on:storage')
 assert 'usb' not in r and 'jffs' in r
 pkg=path.parent/'memcheck.sh'
 install='install:memcheck\n'+pathlib.Path('docs/plugins/memcheck.sh').read_text()
 assert not execute('run:memcheck')['ok']
 assert not execute(install.replace('awk','bad'))['ok'] and not pkg.exists()
 assert execute(install)['memcheck']=='installed' and pkg.stat().st_mode&0o777==0o600
 assert execute('status')['memcheck']=='installed'
 if sys.platform.startswith('linux'):
  snap=execute('run:memcheck')
  assert snap['ok'] and snap['memcheck']=='installed'
  total,available,swap,free=snap['memory']
  assert total>0 and 0<=available<=total and 0<=free<=swap
  print('PASS Linux diagnostic execution and memory bounds')
 stamp=pkg.stat().st_mtime_ns
 assert execute(install)['ok'] and stamp==pkg.stat().st_mtime_ns
 pkg.write_bytes(b'X'+pkg.read_bytes()[1:])
 assert execute('status')['memcheck']=='invalid'
 assert not execute('run:memcheck')['ok']
 assert execute('remove:memcheck')['memcheck']=='absent' and not pkg.exists()
 pkg.symlink_to('state')
 assert not execute(install)['ok'] and not execute('run:memcheck')['ok']
 assert execute('remove:memcheck')['ok'] and path.exists()
 path.write_text('bad')
 assert not execute('status')['ok']
 path.unlink()
 path.symlink_to('../api')
 assert not execute('on:monitor')['ok']
 print('PASS device API state persistence, idempotency, USB-independent storage, invalid state and requests')
