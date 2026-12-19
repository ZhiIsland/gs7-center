import sys,tempfile,json,subprocess,pathlib
def execute(op):
 return json.loads(subprocess.check_output(['./api',op],cwd=root))
with tempfile.TemporaryDirectory() as root:
 subprocess.run(['cc','-Wall','-Werror','tests/api.c','-o',root+'/api']+([] if sys.platform=='darwin' else ['-lcrypto']),check=True)
 path=pathlib.Path(root)/'config'/'state'
 r=execute('status')
 assert r['ok'] and sum(r['enabled'].values())==5 and not path.exists()
 assert execute('off:storage')['enabled']['storage']==0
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
