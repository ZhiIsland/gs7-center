import tempfile,json,subprocess,pathlib
def execute(op):
 return json.loads(subprocess.check_output(['./api',op],cwd=root))
with tempfile.TemporaryDirectory() as root:
 subprocess.run(['cc','-Wall','-Werror','tests/api.c','-o',root+'/api'],check=True)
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
 path.write_text('bad')
 assert not execute('status')['ok']
 path.unlink()
 path.symlink_to('../api')
 assert not execute('on:monitor')['ok']
 print('PASS device API state persistence, idempotency, USB-independent storage, invalid state and requests')
