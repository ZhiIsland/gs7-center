"""P3 Linux cross-request checks for the actual memcheck handlers.

Each API call is a new process. All files belong to a private temporary tree,
and this standalone test adopts the detached workers to check their exit.
"""
import ctypes
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile
import time


ROOT = Path(__file__).resolve().parents[1]
INSTALL = 'install:memcheck\n' + (ROOT / 'docs/plugins/memcheck.sh').read_text()
UPGRADE = 'upgrade:memcheck\n' + (ROOT / 'docs/plugins/memcheck-1.1.sh').read_text()
START, POLL, CANCEL = 'start:memcheck', 'poll:memcheck:', 'cancel:memcheck:'
RUN, REMOVE = 'run:memcheck', 'remove:memcheck'

# Only the deterministic timing and failure cases use this wrapper. The
# normal binary below is built directly from tests/api.c without any hooks.
HARNESS = r'''
#include <stdlib.h>
#include "src/memrun.h"
static int mode;
static int fixture(int fd,unsigned long values[4],int uptime,const struct gs_diag_control *control){
    if(mode=='F')return -1;
    if(mode=='C'){
        /* Empty input with an open writer blocks the actual restricted shell. */
        int input[2];
        if(pipe(input))return -1;
        int rc=gs_diag_supervise(input[0],values,uptime,control);
        close(input[0]);close(input[1]);
        return rc;
    }
    if(mode!='G')return gs_diag_supervise(fd,values,uptime,control);
    poll(NULL,0,1000);
    values[0]=100;
    values[1]=70;
    values[2]=10;
    values[3]=5;
    return 0;
}
#define gs_diag_supervise fixture
#define main request_main
#include "tests/api.c"
#undef main
int main(int argc,char **argv){
    if(argc!=3)return 2;
    mode=argv[2][0];
    return request_main(2,argv);
}
'''


def reap():
    # This test process runs only the API harness and compiler. Do not rely on
    # a container's PID 1 to collect orphaned grandchildren.
    deadline = time.monotonic() + 4
    forced = False
    while True:
        try:
            pid, _ = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            break
        if pid:
            continue
        if time.monotonic() > deadline:
            forced = True
            children = Path(f'/proc/self/task/{os.getpid()}/children')
            for child in children.read_text().split():
                try:
                    os.kill(int(child), signal.SIGKILL)
                except ProcessLookupError:
                    pass
            if time.monotonic() > deadline + 2:
                raise AssertionError('worker failed to exit after termination')
        time.sleep(0.01)
    assert not forced, 'a worker outlived the request budget'


def check(root):
    jobs = root / 'jobs'
    package = root / 'config/memcheck.sh'
    cc = ['cc', '-Wall', '-Werror', '-I', str(ROOT),
          '-DGS_JOB_HOME=' + json.dumps(str(jobs))]
    subprocess.run([*cc, str(ROOT / 'tests/api.c'), '-lcrypto', '-o', 'api'],
                   cwd=root, check=True)
    subprocess.run([*cc, '-DGS_JOB_TTL_MS=500', '-x', 'c', '-', '-lcrypto', '-o', 'fixture'],
                   cwd=root, input=HARNESS, text=True, check=True)

    def request(op='status', mode=''):
        command = ['./fixture', op, mode] if mode else ['./api', op]
        proc = subprocess.run(command, cwd=root, check=True, timeout=4,
                              capture_output=True, text=True)
        return json.loads(proc.stdout)

    def reject(op, mode=''):
        assert request(op, mode) == {'ok': False}, op[:40]

    def installed(response, version):
        assert response['ok'] and response['memcheck'] == 'installed', response
        assert response['memcheckVersion'] == version
        assert response['memcheckAsync'] == 1 and response['enabled']['monitor'] == 1

    def start(version, mode=''):
        response = request(START, mode)
        installed(response, version)
        assert response['jobState'] == 'running' and 'memory' not in response, response
        assert re.fullmatch('[a-f0-9]{32}', response['jobId']), response
        return response['jobId']

    def finish(token, version, expected='done'):
        deadline = time.monotonic() + 4
        while True:
            result = request(POLL + token)
            installed(result, version)
            assert result['jobId'] == token
            state = result['jobState']
            if state == 'running':
                assert 'memory' not in result
                assert time.monotonic() < deadline, 'job did not finish'
                time.sleep(0.02)
                continue
            assert state == expected, result
            if state in ('failed', 'cancelled'):
                assert 'memory' not in result
            else:
                total, available, swap, free = result['memory']
                assert total > 0 and 0 <= available <= total and 0 <= free <= swap
            reap()
            return result

    assert not jobs.exists()
    assert request()['memcheckAsync'] == 1
    reject(START)
    for op in ('start:other', START + ' ', START + '\n', 'poll:memcheck', POLL,
               POLL + 'a' * 31, POLL + 'a' * 33, POLL + 'A' * 32, POLL + 'g' * 32,
               POLL + '../' + '0' * 29, POLL + '0' * 32, POLL + '0' * 32 + '\n'):
        reject(op)
    installed(request(INSTALL), '1.0')
    if jobs.exists():
        jobs.rmdir()
    target = root / 'private-target'
    target.mkdir(mode=0o700)
    jobs.symlink_to(target, target_is_directory=True)
    reject(START)
    installed(request(), '1.0')
    assert not list(target.iterdir())
    jobs.unlink()
    jobs.mkdir()
    jobs.chmod(0o755)
    reject(START)
    installed(request(), '1.0')
    jobs.rmdir()

    token = start('1.0')
    finish(token, '1.0')
    assert jobs.stat().st_mode & 0o777 == 0o700
    record = jobs / 'memory'
    assert record.is_file() and not record.is_symlink() and record.stat().st_mode & 0o077 == 0
    wrong = ('0' if token[0] != '0' else '1') + token[1:]
    reject(POLL + wrong)
    reject(POLL + token + 'x')

    reject(CANCEL + token)  # Already done.
    cancelled = start('1.0', 'C')
    time.sleep(0.05)
    for op in (CANCEL, CANCEL + token, CANCEL + cancelled + 'x',
               CANCEL + '0' * 32, 'cancel:uptime:' + cancelled):
        reject(op)
    assert request(POLL + cancelled)['jobState'] == 'running'
    before = time.monotonic()
    response = request(CANCEL + cancelled)
    assert response['jobState'] == 'running' and response['jobId'] == cancelled
    reject(CANCEL + cancelled)
    finish(cancelled, '1.0', expected='cancelled')
    assert time.monotonic() - before < 1, 'cancel did not interrupt the 1.5 second runner'
    reject(CANCEL + cancelled)

    busy = start('1.0', 'G')
    assert busy != token
    reject(POLL + token)
    assert request(POLL + busy)['jobState'] == 'running'
    for op in (START, RUN, REMOVE, UPGRADE):
        reject(op)
    installed(request(), '1.0')
    assert finish(busy, '1.0')['memory'] == [100, 70, 10, 5]
    assert request(RUN)['memory'][0] > 0

    failed = start('1.0', 'F')
    finish(failed, '1.0', expected='failed')
    installed(request(UPGRADE), '1.1')
    reject(POLL + failed)  # A package change invalidates the previous slot.
    token = start('1.1')
    finish(token, '1.1')
    reject(POLL + failed)
    assert request(RUN)['memory'][0] > 0

    # Poll with the same implementation compiled with a short TTL.
    time.sleep(0.65)
    reject(POLL + token, 'T')
    reject(CANCEL + token, 'T')
    expired = start('1.1', 'C')
    time.sleep(0.6)
    reject(CANCEL + expired, 'T')
    assert request(POLL + expired)['jobState'] == 'running'
    assert request(CANCEL + expired)['jobId'] == expired
    finish(expired, '1.1', expected='cancelled')
    record.write_bytes(b'truncated')
    reject(POLL + token)
    record.unlink()
    protected = target / 'untouched'
    protected.write_bytes(b'protected')
    protected.chmod(0o600)
    for kind in ('symlink', 'hardlink', 'fifo', 'insecure-mode'):
        if kind == 'symlink':
            record.symlink_to(protected)
        elif kind == 'hardlink':
            os.link(protected, record)
        elif kind == 'fifo':
            os.mkfifo(record)
        else:
            record.touch()
            record.chmod(0o644)
        reject(START)
        reject(POLL + token)
        installed(request(), '1.1')
        assert protected.read_bytes() == b'protected'
        record.unlink()
    token = start('1.1')
    finish(token, '1.1')
    damaged = b'X' + package.read_bytes()[1:]
    package.write_bytes(damaged)
    assert request()['memcheck'] == 'invalid'
    reject(POLL + token)
    reject(CANCEL + token)
    reject(START)
    reject(RUN)
    assert request(REMOVE)['memcheck'] == 'absent'
    reject(START)
    print('PASS cross-process async memcheck 1.0/1.1, sync fallback, invalid and '
          'expired IDs, interrupted diagnostic jobs, busy operations, failure recovery, private storage and corruption')


if __name__ == '__main__':
    if not sys.platform.startswith('linux'):
        print('SKIP async memory jobs require Linux')
        sys.exit(0)
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(36, 1, 0, 0, 0) != 0:  # PR_SET_CHILD_SUBREAPER
        raise OSError(ctypes.get_errno(), 'cannot adopt diagnostic workers')
    with tempfile.TemporaryDirectory() as tmp:
        try:
            check(Path(tmp).resolve())
        finally:
            reap()
