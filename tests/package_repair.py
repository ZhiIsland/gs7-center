"""P4 fixed-package repair API and one-shot storage errors, isolated from JFFS."""
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
PAYLOAD = (ROOT/'docs/plugins/memcheck.sh').read_bytes()
REPAIR = b'repair:memcheck\n' + PAYLOAD

# Faults exist only in the temporary test binary. The normal POST body decoder,
# directory checks, operation whitelist and firmware digest are exercised.
HARNESS = r'''
#include <stdio.h>
#include <stdlib.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/file.h>
#include "src/memrun.h"
static const char *fault;
static int triggered;
static int fail(const char *point){
    if(triggered || strcmp(point,fault)) return 0;
    triggered=1;
    errno=ENOSPC;
    return 1;
}
static ssize_t test_write(int fd,const void *buf,size_t len){
    if(fail("full"))return -1;
    if(fail("short"))return write(fd,buf,len-1);
    return write(fd,buf,len);
}
static int test_sync(int fd){
    static int count;
    const char *point[]={"file-sync","prepare-sync","commit-sync"};
    if(count==2 && fail("rollback"))return -1;
    if(count<3 && fail(point[count++]))return -1;
    return fsync(fd);
}
static int test_rename(const char *from,const char *to){
    if(triggered && !strcmp(fault,"rollback")){errno=EIO;return -1;}
    return fail("rename")?-1:rename(from,to);
}
static int test_stat(int fd,struct stat *st){
    int result=fstat(fd,st);
    if(!result && S_ISREG(st->st_mode) && fail("owner"))st->st_uid++;
    return result;
}
static ssize_t test_pread(int fd,void *p,size_t len,off_t offset){
    ssize_t n=pread(fd,p,len,offset);
    if(n>0 && fail("corrupt-stage"))((char *)p)[0]^=1;
    return n;
}
#define fstat test_stat
#define write test_write
#define fsync test_sync
#define pread test_pread
#define open(path,flags,...) (((flags)&O_CREAT)&&fail("create") ? -1 : open(path,flags,##__VA_ARGS__))
#define link(a,b) (fail("backup") ? -1 : link(a,b))
#define rename test_rename
#define unlink(path) (fail("cleanup") ? -1 : unlink(path))
#define read(fd,buf,n) (fail("read") ? -1 : read(fd,buf,n))
#define gs_memrun(fd,values) (abort(),gs_memrun(fd,values))
#define GS_HOME "./config"
#include "src/center_api.h"
int main(int argc,char **argv){
    FILE *in=tmpfile();
    int c;
    if(!in||argc!=2)return 2;
    fault=argv[1];
    while((c=getchar())!=EOF)fputc(c,in);
    int n=ftell(in);
    rewind(in);
    gs_input(NULL,in,n,NULL);
    gs_output(NULL,stdout);
    fclose(in);
    return !*fault||triggered?0:3;
}
'''


def check(root):
    directory = Path(root)/'config'
    package = directory/'memcheck.sh'

    def request(body=REPAIR, fault=''):
        proc = subprocess.run(['./repair', fault], cwd=root, input=body,
                              capture_output=True, check=True, timeout=5)
        return json.loads(proc.stdout)

    def reject(body=REPAIR, fault=''):
        assert request(body, fault) == {'ok': False}, fault or body[:20]

    reject()
    assert not directory.exists()
    directory.mkdir(mode=0o700)
    reject()
    assert not package.exists()
    assert request(b'install:memcheck\n' + PAYLOAD)['memcheck'] == 'installed'
    original = package.stat().st_ino
    reject()
    reject(fault='read')
    assert package.read_bytes() == PAYLOAD and package.stat().st_ino == original

    damaged = b'X' + PAYLOAD[1:]
    package.write_bytes(damaged)
    for bad in [REPAIR[:-1], REPAIR + b'\n', REPAIR + b'\0',
                REPAIR.replace(b'awk', b'bad'), REPAIR.replace(b'\n', b'\r\n', 1),
                b'repair:missing\n' + PAYLOAD, b'repair:memcheck', b'repair:memcheck\n',
                b'install:memcheck\n' + PAYLOAD]:
        reject(bad)
    with package.open('rb') as locked:
        fcntl.flock(locked, fcntl.LOCK_EX | fcntl.LOCK_NB)
        reject()
    for mode in (0o644, 0o700, 0o000):
        package.chmod(mode)
        reject()
    package.chmod(0o600)
    for fault in ('owner', 'create', 'full', 'short', 'file-sync', 'corrupt-stage',
                  'backup', 'prepare-sync', 'rename', 'commit-sync', 'cleanup'):
        reject(fault=fault)
        assert set(directory.iterdir()) == {package}, fault
        assert package.read_bytes() == damaged and package.stat().st_ino == original, fault
        assert package.stat().st_nlink == 1, fault

    # If the post-rename sync and the rollback both fail, retain the old
    # inode in the backup instead of discarding the only remaining copy.
    reject(fault='rollback')
    backup, = directory.glob('pkg.*.old')
    assert package.read_bytes() == PAYLOAD
    assert backup.stat().st_ino == original and backup.read_bytes() == damaged
    backup.replace(package)

    for content in (damaged, b'', PAYLOAD[:-1], PAYLOAD + b'!'):
        package.write_bytes(content)
        package.chmod(0o400)
        with package.open('rb') as old:
            result = request()
            assert result['ok'] and result['memcheck'] == 'installed' and 'memory' not in result
            assert old.read() == content and os.fstat(old.fileno()).st_ino != package.stat().st_ino
        assert package.read_bytes() == PAYLOAD and package.stat().st_mode & 0o777 == 0o600
        assert set(directory.iterdir()) == {package}
        reject()

    target = directory/'other'
    package.unlink()
    target.write_bytes(damaged)
    target.chmod(0o600)
    package.symlink_to(target.name)
    reject()
    assert package.is_symlink()
    package.unlink()
    os.link(target, package)
    reject()
    assert target.read_bytes() == damaged and package.samefile(target)
    package.unlink()
    os.mkfifo(package)
    reject()
    assert package.is_fifo()
    package.unlink()
    package.mkdir()
    reject()
    assert package.is_dir()
    print('PASS explicit memcheck repair, invalid requests, file safety, locking, '
          'atomic replacement, storage failures, rollback and cleanup')


with tempfile.TemporaryDirectory() as folder:
    libs = [] if sys.platform == 'darwin' else ['-lcrypto']
    subprocess.run(['cc', '-Wall', '-Werror', '-I', str(ROOT), '-x', 'c',
                    '-', '-o', 'repair', *libs], cwd=folder, input=HARNESS,
                   text=True, check=True)
    check(folder)
