"""P4: isolated memcheck 1.0 <-> 1.1 transitions and interruption tests."""
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
V10 = (ROOT / 'docs/plugins/memcheck.sh').read_bytes()
V11 = (ROOT / 'docs/plugins/memcheck-1.1.sh').read_bytes()
INSTALL = b'install:memcheck\n' + V10
REPAIR = b'repair:memcheck\n' + V10
UPGRADE = b'upgrade:memcheck\n' + V11
ROLLBACK = b'rollback:memcheck'
REMOVE = b'remove:memcheck'
RUN = b'run:memcheck'

# Use the production POST decoder, locking, integrity checks and staging code.
# Never execute a fixture. Digest checks precede this test runner, which
# reports the length of the exact pipe contents instead of running a shell.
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
    if(triggered||strcmp(point,fault))return 0;
    triggered=1;
    errno=ENOSPC;
    return 1;
}
static ssize_t stage_write(int fd,const void *buf,size_t n){
    if(fail("full"))return -1;
    if(fail("short"))return write(fd,buf,n-1);
    if(fail("interrupted-write")){
        if(write(fd,buf,n/2)<0)abort();
        _exit(88);
    }
    return write(fd,buf,n);
}
static int stage_sync(int fd){
    static int count;
    if(++count==1&&fail("file-sync"))return -1;
    if(count==2&&(fail("dir-sync")||fail("double-failure")))return -1;
    /* Force the compensating replace after a failed directory sync. */
    if(count==2&&!strncmp(fault,"restore-",8)){errno=EIO;return -1;}
    int rc=fsync(fd);
    if(!rc&&((count==1&&fail("after-file-sync"))||
             (count==2&&fail("after-dir-sync"))))_exit(88);
    return rc;
}
static ssize_t stage_read(int fd,void *buf,size_t n,off_t offset){
    ssize_t count=pread(fd,buf,n,offset);
    if(count>0&&fail("corrupt-stage"))((char *)buf)[0]^=1;
    return count;
}
static int stage_rename(const char *from,const char *to){
    static int count;
    if(++count==2&&fail("restore-before-rename"))_exit(88);
    if(fail("before-rename"))_exit(88);
    if(fail("rename")||(triggered&&!strcmp(fault,"double-failure")))return -1;
    int rc=rename(from,to);
    if(!rc&&fail("after-rename"))_exit(88);
    if(!rc&&count==2&&fail("restore-after-rename"))_exit(88);
    return rc;
}
static int snapshot(int fd,unsigned long values[4]){
    char data[4097];
    ssize_t n=read(fd,data,sizeof(data));
    if(n<=0||read(fd,data,1)!=0)abort();
    values[0]=(unsigned long)n;
    return 0;
}
#define write stage_write
#define pread stage_read
#define fsync stage_sync
#define rename stage_rename
#define gs_memrun(fd,values) (0?gs_memrun(fd,values):snapshot(fd,values))
#define GS_HOME "./config"
#include "src/center_api.h"
int main(int argc,char **argv){
    if(argc!=2)return 2;
    fault=argv[1];
    char body[8192];
    size_t n=fread(body,1,sizeof(body),stdin);
    FILE *input=tmpfile();
    if(!input||fwrite(body,1,n,input)!=n)return 2;
    rewind(input);
    gs_input(NULL,input,(int)n,NULL);
    fclose(input);
    gs_output(NULL,stdout);
    return !*fault||triggered?0:3;
}
'''


def check(root):
    directory = root / 'config'
    active = directory / 'memcheck.sh'
    stage = directory / 'memcheck.stage'

    def request(body=b'status', fault='', interrupted=False):
        p = subprocess.run(['./upgrade', fault], cwd=root, input=body,
                           capture_output=True, timeout=4)
        if interrupted:
            assert p.returncode == 88 and not p.stdout, (p.returncode, p.stderr)
            return
        assert p.returncode == 0, (fault, p.returncode, p.stderr)
        return json.loads(p.stdout)

    def reject(body, fault=''):
        assert request(body, fault) == {'ok': False}, (body[:20], fault)

    def expect(data, body=b'status'):
        r = request(body)
        assert r['ok'] and r['memcheck'] == 'installed', r
        assert r['memcheckVersion'] == ('1.0' if data == V10 else '1.1')
        assert r['memcheckRollback'] == int(data == V11)
        assert active.read_bytes() == data and active.stat().st_nlink == 1

    for op in (UPGRADE, ROLLBACK, b'install:memcheck\n' + V11):
        reject(op)
    assert not directory.exists()
    expect(V10, INSTALL)
    for bad in (ROLLBACK, UPGRADE[:-1], UPGRADE + b'!', UPGRADE + b'\0',
                UPGRADE.replace(b'awk', b'bad'), b'upgrade:memcheck\n' + V10,
                b'upgrade:other\n' + V11, b'repair:memcheck\n' + V11):
        reject(bad)
    expect(V10)

    for old, new, op, reverse in ((V10, V11, UPGRADE, ROLLBACK),
                                  (V11, V10, ROLLBACK, UPGRADE)):
        expect(old)
        assert request(RUN)['memory'][0] == len(old)
        reject(REPAIR)
        reject(reverse)
        if old == V11:
            reject(INSTALL)
            reject(ROLLBACK + b'\n')
        for path in (active, directory):
            fd = os.open(path, os.O_RDONLY)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                reject(op)
                reject(REMOVE)
                reject(RUN)
                if path == active:
                    expect(old)
            finally:
                os.close(fd)
        for fault in ('full', 'short', 'file-sync', 'corrupt-stage', 'rename', 'dir-sync'):
            reject(op, fault)
            expect(old)
            assert set(directory.iterdir()) == {active}, fault
        reject(op, 'double-failure')
        expect(new)
        expect(old, reverse)
        # Each request starts a fresh process. Crashes model lost replies
        # and released locks, not power loss or filesystem persistence.
        for fault, current, leftover in (
                ('interrupted-write', old, new[:len(new) // 2]),
                ('after-file-sync', old, new),
                ('before-rename', old, new),
                ('after-rename', new, None),
                ('after-dir-sync', new, None),
                ('restore-before-rename', new, old),
                ('restore-after-rename', old, None)):
            request(op, fault, interrupted=True)
            paths = {active} if leftover is None else {active, stage}
            assert set(directory.iterdir()) == paths, fault
            if leftover is not None:
                assert stage.read_bytes() == leftover, fault
            expect(current)
            assert request(RUN)['memory'][0] == len(current), fault
            # Neither status nor run may promote or clean a staged file.
            assert set(directory.iterdir()) == paths, fault
            if leftover is not None:
                assert stage.read_bytes() == leftover, fault
            if current == new:
                reject(op)  # The transition already happened.
            else:
                expect(new, op)
            expect(new)
            assert set(directory.iterdir()) == {active}, fault
            expect(old, reverse)
        active.write_bytes(b'X' + old[1:])
        r = request()
        assert (r['memcheck'], r['memcheckVersion'], r['memcheckRollback']) == ('invalid', '', 0)
        for action in (RUN, UPGRADE, ROLLBACK):
            reject(action)
        expect(V10, REPAIR)
        if old == V11:
            expect(V11, UPGRADE)
        expect(new, op)

    target = directory / 'untouched'
    target.write_bytes(b'protected')
    target.chmod(0o600)
    for path in (stage, active):
        if path == active:
            path.unlink()
        for link in ('symlink', 'hardlink', 'fifo'):
            if link == 'symlink':
                path.symlink_to(target.name)
            elif link == 'hardlink':
                os.link(target, path)
            else:
                os.mkfifo(path)
            reject(UPGRADE)
            assert target.read_bytes() == b'protected'
            path.unlink()
    expect(V10, INSTALL)
    request(UPGRADE, 'before-rename', interrupted=True)
    for _ in range(2):
        r = request(REMOVE)
        assert (r['memcheck'], r['memcheckVersion'], r['memcheckRollback']) == ('absent', '', 0)
        assert set(directory.iterdir()) == {target}
    expect(V10, INSTALL)
    expect(V11, UPGRADE)
    assert request(REMOVE)['memcheck'] == 'absent'
    assert set(directory.iterdir()) == {target}
    print('PASS pinned upgrade and rollback, status, locks, storage faults, '
          'interrupted writes, sync and restore, retries, stage cleanup, '
          'invalid content, unsafe links and removal')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as tmp:
        libs = [] if sys.platform == 'darwin' else ['-lcrypto']
        subprocess.run(['cc', '-Wall', '-Werror', '-I', str(ROOT), '-x', 'c',
                        '-', '-o', 'upgrade', *libs], cwd=tmp, input=HARNESS,
                       text=True, check=True)
        check(Path(tmp))
