"""Regression guard for the center's built-in storage boundary, not a boot test."""
from pathlib import Path
import re

src=Path(__file__).resolve().parents[1]/'src'
api=(src/'center_api.h').read_text()
# Review every new absolute path in the CGI, including any extra state files.
paths=set(re.findall(r'"(/[^"]*)"',api))
expected={'/','/jffs/.gs7-center','/state','/state.XXXXXX','/jffs',
          '/sys/module/mtkhnat','/sys/module/mtk_wed'}
assert paths==expected,paths^expected
for name in ('center.js','center.html','plot.js','space.js','bundle.js','backup.js','httpd.py','integrate.py','center_api.h','memrun.h','child_fds.h','package.h','async_memory.h','volume_stats.h','ddns_status.h','ddns_control.h','ddns_ipc.h','ddns_upload.h','ddns_fetch.h','ddns_files.h','ddns_service.h','ddns_spec.h','../tools/ddns_install.c'):
    text=(src/name).read_text()
    assert not re.search(r'/tmp/mnt|/mnt/|/opt/|/dev/sd|GS7USB|/proc/(self/)?mounts',text),name
web=(src/'volume_web.h').read_text()
assert set(re.findall(r'"(/[^"]*)"',web))=={'/usr/sbin/gs7-volume','/tmp/mnt/%s'}
assert 'execve(GS_VOLUME_CTL,args,env)' in web
assert not re.search(r'\b(open|openat|fopen|stat|access|system|popen|mount|swapon|swapoff)\s*\(',web)
print('PASS no external mount access in HTTP process, only explicit helper arguments')
