"""P3-05 fixed preferences. Only disposable directories, never a router."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
FLAGS = ['-std=gnu11', '-Wall', '-Werror', '-O2']
SOURCE = r'''
#define _GNU_SOURCE
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <unistd.h>
#define GS_HOME "./center"
#define GS_DDNS_WEB https
static int https,published;
static const char *fault;
static int mode(const char *s){return !strcmp(fault,s);}
static int publish(int a,const char *b,int c,const char *d){
 if(mode("rename"))return -1;
 int result=renameat(a,b,c,d);
 if(!result)published=1;
 return result;
}
static int sync_file(int fd){
 if(mode("sync")||(published&&mode("late_sync")))return -1;
 if(mode("crash"))_exit(77);
 if(mode("damage")&&!published&&pwrite(fd,"XXXX",4,0)!=4)_exit(78);
 if(mode("race")&&!published){
  int other=open(GS_HOME "/preferences",O_WRONLY|O_NOFOLLOW);
  if(other<0||write(other,"1GC\n",4)!=4||close(other))_exit(79);
 }
 return fsync(fd);
}
static ssize_t write_file(int fd,const void *data,size_t len){
 return write(fd,data,mode("short")?len-1:len);
}
static ssize_t read_file(int fd,void *data,size_t len){
 if(published&&mode("late_read"))return -1;
 return read(fd,data,len);
}
#define read read_file
#define renameat publish
#define fsync sync_file
#define write write_file
#ifdef REAL_API
#include <sys/vfs.h>
#define GS_DDNS_JFFS 1
static int mock_volume(int fd,struct statfs *fs){
 if(fstatfs(fd,fs))return -1;
 if(!mode("unmounted"))fs->f_type=0x24051905UL;
 return 0;
}
static int capacity(int fd,struct statvfs *info){
 if(fstatvfs(fd,info))return -1;
 if(mode("readonly"))info->f_flag|=ST_RDONLY;
 if(mode("full"))info->f_bavail=4096*1024/info->f_frsize;
 return 0;
}
#define fstatfs mock_volume
#define fstatvfs capacity
#include "center_api.h"
#else
/* Only volume metadata and spare space are simulated in the host test. */
static int gs_settings_root(char *path,struct stat *base){
 if(mode("unmounted"))return -1;
 int fd=open(path,O_RDONLY|O_DIRECTORY|O_NOFOLLOW);
 if(fd>=0&&fstat(fd,base))_exit(80);
 return fd;
}
static int gs_settings_room(int fd,int extra){
 return fd>=0&&!mode("readonly")&&!mode("full")&&!(mode("late_full")&&!extra);
}
#include "preferences.h"
#endif
int main(int argc,char **argv){
 if(argc!=3)return 2;
 fault=argv[1];https=!mode("http");
#ifdef REAL_API
 char command[200];
 int n=snprintf(command,sizeof(command),"preferences:%s",argv[2]);
 if(n<1||n>=(int)sizeof(command)-2)return 3;
 if(mode("nul")){command[n++]=0;command[n++]='x';}
 FILE *body=fmemopen(command,n,"r");
 if(!body)return 4;
 gs_input(NULL,body,n,NULL);
 fclose(body);
 gs_output(NULL,stdout);
#else
 gs_preferences_reply(stdout,argv[2]);
#endif
 puts("");
 return 0;
}
'''


def expected(unit='MiB', fmt='detailed'):
    return {'ok': True, 'preferences': {'memcheck': {'unit': unit}, 'uptime': {'format': fmt}}}


def host():
    with tempfile.TemporaryDirectory() as folder:
        base = Path(folder)
        home = base / 'center'
        path = home / 'preferences'
        stage = home / '.preferences.new'
        private = base / 'private'
        private.write_text('keep')
        subprocess.run(['cc', *FLAGS, '-I', ROOT/'src', '-x', 'c', '-', '-o', base/'probe'],
                       input=SOURCE.encode(), check=True, timeout=20)

        def request(command='status', fault='', error=None):
            proc = subprocess.run([base/'probe', fault, command], cwd=base, capture_output=True, timeout=3)
            if fault == 'crash':
                assert proc.returncode == 77 and not proc.stdout
                return
            assert not proc.returncode and not proc.stderr, proc.stderr
            reply = json.loads(proc.stdout)
            if error:
                assert reply == {'ok': False, 'error': 'preferences_' + error}, reply
            else:
                assert reply['ok'], reply
            return reply

        change = 'set memcheck GiB'
        compact = 'set uptime compact'
        for op in ('status', 'reset uptime', 'reset memcheck', 'set memcheck MiB', 'set uptime detailed'):
            assert request(op) == expected()
            request(op, 'http', 'rejected')
        pair = 'restore MD GC'
        assert request('restore MD MD') == expected()
        request('restore GD MC', error='conflict')
        request(pair, 'http', 'rejected')
        for bad in ('restore', 'restore  MD GC', 'restore MD  GC', 'restore MD GC ', 'restore MD GC\n',
                    'restore MD TC', 'restore MG MC', 'restore CD GC', 'restore MD Gd', 'restore MD GCx', '', 'set memcheck compact', 'set uptime MiB', 'set memcheck MB',
                    'set uptime short', 'reset all', 'reset ../state', 'set ddns-go token',
                    'set memcheck  GiB', change+' ', change+'\n', compact+' ../state'):
            request(bad, error='rejected')
        for fault in ('readonly', 'full', 'unmounted'):
            request(change, fault, 'storage')
            request(pair, fault, 'storage')
        assert not home.exists()
        home.symlink_to(base, target_is_directory=True)
        request(change, error='rejected')
        home.unlink()
        assert request(pair) == expected('GiB', 'compact')
        assert path.read_bytes() == b'1GC\n'
        assert request('restore GC MD') == expected()
        assert request(change) == expected('GiB')
        assert home.stat().st_mode & 0o7777 == 0o700
        assert path.stat().st_mode & 0o7777 == 0o600 and path.read_bytes() == b'1GD\n'
        initial = path.stat()
        assert request(change) == expected('GiB')
        assert (initial.st_ino, initial.st_mtime_ns) == (path.stat().st_ino, path.stat().st_mtime_ns)
        switch = home/'state'
        switch.write_bytes(b'10101')
        token = home/'ddns-go/service.json'
        token.parent.mkdir()
        token.write_text('secret-marker')
        fd = os.open(home, os.O_RDONLY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            request(compact, error='busy')
            request('restore GD MC', error='busy')
        finally:
            os.close(fd)
        for fault in ('full', 'readonly', 'unmounted', 'short', 'sync', 'damage', 'late_full', 'rename'):
            request(compact, fault, 'storage')
            request('restore GD MC', fault, 'storage')
            assert request() == expected('GiB') and not stage.exists()
        assert request('status', 'readonly') == expected('GiB')
        request(compact, 'crash')
        assert stage.exists() and request() == expected('GiB')
        assert request(compact) == expected('GiB', 'compact') and not stage.exists()
        assert request('reset memcheck') == expected('MiB', 'compact')
        request('reset uptime', 'late_sync', 'uncertain')
        assert request() == expected()
        request(change, 'late_read', 'uncertain')
        assert request() == expected('GiB')
        assert request('reset memcheck') == expected()
        request(pair, 'crash')
        assert stage.exists() and request() == expected()
        request('restore MC GD', error='conflict')
        assert request(pair) == expected('GiB', 'compact') and not stage.exists()
        request(pair, error='conflict')
        assert request('restore GC MD') == expected()
        request('restore MD MC', 'race', 'busy')
        assert request() == expected('GiB', 'compact')
        assert request('reset uptime') == expected('GiB')
        stage.symlink_to(private)
        request(compact, error='storage')
        assert stage.is_symlink()
        stage.unlink()
        home.chmod(0o755)
        request(error='rejected')
        home.chmod(0o700)
        path.chmod(0o644)
        request(change, error='rejected')
        path.unlink()
        for make in (lambda: path.symlink_to(private), lambda: os.link(private, path),
                     lambda: os.mkfifo(path, 0o600), lambda: path.write_bytes(b'1MX\n'),
                     lambda: path.write_bytes(b'1MD\nextra'), lambda: path.write_bytes(b'1')):
            make()
            if not path.is_symlink():
                path.chmod(0o600)
            request(error='rejected')
            request(change, error='rejected')
            path.unlink()
        assert private.read_text() == 'keep' and switch.read_bytes() == b'10101'
        assert token.read_text() == 'secret-marker'
        assert sorted(f.name for f in home.iterdir()) == ['ddns-go', 'state']
    print('PASS preference fields, HTTPS, private files, locking, no-op, interrupted write and selective reset')


def arm64():
    script = r'''
set -eu
test "$(uname -m)" = aarch64
cc -std=gnu11 -Os -Wall -Werror -DREAL_API -I/src -x c - -lcrypto -o probe
./probe normal status
./probe http status
./probe http 'set memcheck GiB'
./probe nul 'set uptime compact'
./probe unmounted 'set uptime compact'
./probe full 'set uptime compact'
test ! -e center
./probe normal 'set uptime compact'
./probe normal 'set memcheck GiB'
./probe normal status
./probe readonly 'reset uptime'
./probe normal 'reset uptime'
./probe normal 'reset memcheck'
./probe normal 'restore MD GC'
./probe normal 'restore MD MC'
./probe http 'restore GC MD'
./probe normal 'restore GC MD'
test "$(stat -c '%a:%s' center/preferences)" = 600:4
test "$(cat center/preferences)" = 1MD
'''
    output = subprocess.check_output([
        'docker', 'run', '--rm', '--pull=never', '--platform', 'linux/arm64', '-i',
        '--network', 'none', '--read-only', '--tmpfs', '/tmp:exec,nosuid,nodev,size=48m,mode=1777',
        '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit', '32',
        '-v', f'{ROOT}/src:/src:ro', '-w', '/tmp', 'gs7-dev:arm64', 'sh', '-ec', script,
    ], input=SOURCE.encode(), timeout=30)
    denied = {'ok': False, 'error': 'preferences_rejected'}
    storage = {'ok': False, 'error': 'preferences_storage'}
    rows = [json.loads(line) for line in output.splitlines()]
    assert rows == [expected(), denied, denied, {'ok': False}, storage, storage,
                    expected('MiB', 'compact'), expected('GiB', 'compact'), expected('GiB', 'compact'),
                    storage, expected('GiB'), expected(), expected('GiB', 'compact'),
                    {'ok': False, 'error': 'preferences_conflict'}, denied, expected()], rows
    print('PASS ARM64 HTTPS request parser and storage checks on simulated JFFS')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--arm64', action='store_true')
    args = parser.parse_args()
    host()
    if args.arm64:
        arm64()
