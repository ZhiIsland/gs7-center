"""P4-05. Real package handlers, disposable home, one process per request.

Inject EROFS at mutation boundaries and terminate after individual syscalls.
This models interrupted processes and lost responses, not UBIFS power-loss
durability. No plugin is executed and no device paths are used.
"""
import fcntl
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]

HARNESS = r'''
#include <stdio.h>
#include <stdlib.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/file.h>
#include "src/memrun.h"
static const char *point;
static int hit;
static int fault(const char *name){
    if(hit||strcmp(point,name))return 0;
    hit=1;errno=EROFS;return 1;
}
static int completed(int rc,const char *name){
    if(!rc&&fault(name))_exit(88);
    return rc;
}
static ssize_t step_write(int fd,const void *buf,size_t n){
    if(fault("partial")){
        if(write(fd,buf,n/2)!=(ssize_t)(n/2))abort();
        _exit(88);
    }
    ssize_t done=write(fd,buf,n);
    if(done>0&&fault("corrupt")){
        if(pwrite(fd,"X",1,0)!=1)abort();
    }
    return done;
}
static int step_sync(int fd){
    struct stat st;
    static int dirs;
    if(fstat(fd,&st))abort();
    if(!S_ISDIR(st.st_mode))return completed(fsync(fd),"file-sync");
    if(fault("sync-error"))return -1;
    return completed(fsync(fd),++dirs==1?"dir-sync":"second-sync");
}
#define open(path,flags,...) (((flags)&O_CREAT)&&fault("readonly")?-1:open(path,flags,##__VA_ARGS__))
#define write step_write
#define fsync step_sync
#define rename(a,b) (fault("rename-ro")?-1:completed(rename(a,b),"published"))
#define link(a,b) (fault("link-ro")?-1:completed(link(a,b),"linked"))
#define unlink(a) (fault("readonly")?-1:completed(unlink(a),"unlinked"))
#define GS_HOME "./config"
#include "src/center_api.h"
int main(int argc,char **argv){
    if(argc!=2)return 2;
    point=argv[1];
    char input[2048];
    size_t n=fread(input,1,sizeof(input),stdin);
    FILE *in=tmpfile();
    if(!in||!n||n>=sizeof(input)||fwrite(input,1,n,in)!=n)return 2;
    rewind(in);
    gs_input(NULL,in,(int)n,NULL);
    fclose(in);
    gs_output(NULL,stdout);
    return !*point||hit?0:3;
}
'''


def release(plugin, version):
    path = ROOT/'docs/plugins'/f'{plugin}-{version}.tar.gz'
    with tarfile.open(path, 'r:gz') as package:
        member = 'memcheck.sh' if plugin == 'memcheck' else 'payload'
        return package.extractfile(member).read()


def snapshot(path):
    st = path.lstat()
    assert stat.S_ISREG(st.st_mode)
    return (st.st_ino, st.st_nlink, stat.S_IMODE(st.st_mode), path.read_bytes())


def exercise(root, plugin, other):
    directory = root/'config'
    active = directory/f'{plugin}.sh'
    stage = directory/f'{plugin}.stage'
    backup = directory/f'pkg.{plugin}.old'
    v10, v11 = (release(plugin, version) for version in ('1.0', '1.1'))
    install = f'install:{plugin}\n'.encode() + v10
    upgrade = f'upgrade:{plugin}\n'.encode() + v11
    rollback = f'rollback:{plugin}'.encode()
    remove = f'remove:{plugin}'.encode()
    repair = f'repair:{plugin}\n'.encode()
    sibling = directory/f'{other}.sh'
    preserved = {}
    for name, data in [('state', b'10101'), ('preferences', b'1GC'),
                       (sibling.name, release(other, '1.1')), (f'{other}.stage', b'interrupted')]:
        path = directory/name
        path.write_bytes(data)
        path.chmod(0o600)
        preserved[path] = snapshot(path)

    def request(body=b'status', fault='', crash=False):
        result = subprocess.run(['./probe', fault], cwd=root, input=body,
                                capture_output=True, timeout=5)
        assert result.returncode == (88 if crash else 0), (
            plugin, body[:18], fault, result.returncode, result.stderr)
        assert all(snapshot(p) == state for p, state in preserved.items())
        if crash:
            assert not result.stdout
            return
        response = json.loads(result.stdout)
        if response['ok']:
            assert response[other+'Version'] == '1.1'
        else:
            assert response == {'ok': False}
        return response

    def expect(data, hint=''):
        before = {p: snapshot(p) for p in directory.iterdir()}
        status = request()
        assert status['ok'] and before == {p: snapshot(p) for p in directory.iterdir()}
        if data is None:
            assert status[plugin] == 'absent' and not active.exists()
        elif hint:
            assert status[plugin] == 'invalid' and active.read_bytes() == data
            if plugin == 'uptime':
                assert status['uptimeRepairVersion'] == hint
        else:
            assert data in (v10, v11)
            assert status[plugin] == 'installed'
            assert status[plugin+'Version'] == ('1.0' if data == v10 else '1.1')
            assert status[plugin+'Rollback'] == int(data == v11)
            assert snapshot(active)[1:] == (1, 0o600, data)

    def clean():
        assert set(directory.iterdir()) == set(preserved) | ({active} if active.exists() else set())

    def reject(op, point=''):
        assert not request(op, point)['ok'], (plugin, op[:18], point)

    # Read-only writes, corrupted readback and interruptions on either side
    # of rename. A valid leftover may never silently become the active copy.
    for source, target, op, reverse in ((None, v10, install, remove),
                                        (v10, v11, upgrade, rollback),
                                        (v11, v10, rollback, upgrade)):
        expect(source)
        for point in ('readonly', 'corrupt', 'rename-ro'):
            reject(op, point)
            expect(source)
            clean()
        for point in ('partial', 'file-sync', 'published', 'dir-sync'):
            request(op, point, crash=True)
            if point in ('partial', 'file-sync'):
                expect(source)
                assert stage.read_bytes() == (target[:len(target)//2] if point == 'partial' else target)
                reject(op, 'readonly')
                assert stage.exists()
                assert request(op)['ok']
            expect(target)
            clean()
            assert request(reverse)['ok']
        assert request(op)['ok']
        expect(target)

    for version, data in [('1.0', v10), ('1.1', v11)]:
        expect(data)
        # Memcheck repairs to the original release. Uptime requires the
        # matching release, including after a crash while creating a link.
        fixed = data if plugin == 'uptime' else v10
        op = repair + fixed
        damaged = data[:-1] + b'!'
        for point in ('readonly', 'link-ro', 'rename-ro', 'corrupt', 'partial',
                      'file-sync', 'linked', 'dir-sync', 'published', 'second-sync', 'unlinked'):
            active.write_bytes(damaged)
            if point in ('readonly', 'link-ro', 'rename-ro', 'corrupt'):
                reject(op, point)
                clean()
            else:
                request(op, point, crash=True)
            if point in ('published', 'second-sync', 'unlinked'):
                expect(fixed)
                if point != 'unlinked':
                    assert backup.read_bytes() == damaged
                    assert backup.stat().st_ino != active.stat().st_ino
                    reject(remove, 'readonly')
                    assert backup.exists()
                    # A healthy plugin rejects repair, after cleaning the
                    # independently verified post-rename backup.
                    reject(op)
            else:
                expect(damaged, version)
                if point in ('linked', 'dir-sync'):
                    assert active.samefile(backup) and active.stat().st_nlink == 2
                    with active.open('rb') as lock:
                        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        reject(op)
                    reject(op, 'readonly')
                    assert active.samefile(backup)
                assert request(op)['ok'], (plugin, version, point)
            expect(fixed)
            clean()
            if fixed != data:
                assert request(upgrade)['ok']
        # A second name alone, an unrelated backup or a third link cannot
        # qualify a damaged script for automatic backup cleanup.
        active.write_bytes(damaged)
        extra = directory/'unrelated'
        os.link(active, extra)
        reject(op)
        os.link(active, backup)
        reject(op)
        assert active.stat().st_nlink == 3
        extra.unlink()
        backup.unlink()
        backup.write_bytes(b'keep')
        backup.chmod(0o600)
        reject(op)
        assert backup.read_bytes() == b'keep'
        backup.unlink()
        assert request(op)['ok']
        if fixed != data:
            assert request(upgrade)['ok']
        reject(remove, 'readonly')
        expect(data)
        for point in ('unlinked', 'dir-sync', 'sync-error'):
            if point == 'sync-error':
                reject(remove, point)
            else:
                request(remove, point, crash=True)
            expect(None)
            assert request(remove)['ok']
            clean()
            assert request(install)['ok']
            if version == '1.1':
                assert request(upgrade)['ok']
        if version == '1.0':
            assert request(upgrade)['ok']
    assert request(remove)['ok']
    clean()
    for path in preserved:
        path.unlink()
    print('PASS', plugin, '1.0/1.1 interrupted install, transitions, repair links, removal, EROFS and retry')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root/'config').mkdir(mode=0o700)
        libs = [] if sys.platform == 'darwin' else ['-lcrypto']
        subprocess.run(['cc', '-Wall', '-Werror', '-I', str(ROOT), '-x', 'c', '-',
                        '-o', 'probe', *libs], cwd=tmp, input=HARNESS, text=True, check=True)
        exercise(root, 'memcheck', 'uptime')
        exercise(root, 'uptime', 'memcheck')
