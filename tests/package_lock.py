"""Exercise the real center handlers in separate processes with a gated runner."""
import json
from pathlib import Path
import select
import subprocess
import sys
import tempfile


SOURCE = Path(__file__).resolve().parents[1]
# Keep production verification and pipe handling. Replace only the final
# process launcher in this temporary binary to control timing on macOS/Linux.
HARNESS = r'''
#include <stdio.h>
#include "src/memrun.h"

static int gate(int fd, unsigned long values[4]){
    int mode = getchar();
    if(mode == 'R') return gs_memrun(fd,values);
    if(mode == 'G'){
        if(write(2,"!",1)!=1 || getchar()!='S') return -1;
    }
    values[0]=100;
    values[1]=50;
    return 0;
}
#define gs_memrun gate
#include "tests/api.c"
'''


def check(root):
    def request(op, mode=b''):
        result = subprocess.run(['./api', op], cwd=root, input=mode,
                                capture_output=True, check=True, timeout=3)
        assert not result.stderr, result.stderr
        return json.loads(result.stdout)

    install = 'install:memcheck\n' + (SOURCE / 'docs/plugins/memcheck.sh').read_text()
    run, remove = 'run:memcheck', 'remove:memcheck'
    assert request(install)['memcheck'] == 'installed'
    for outcome in ('success', 'error', 'kill'):
        with subprocess.Popen(['./api', run], cwd=root, stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
            try:
                proc.stdin.write(b'G')
                proc.stdin.flush()
                ready, _, _ = select.select([proc.stderr], [], [], 3)
                assert ready and proc.stderr.read(1) == b'!', 'runner not reached'

                # These must finish without waiting for this runner.
                assert request('status')['memcheck'] == 'installed'
                assert request('off:storage')['enabled']['storage'] == 0
                assert request('on:storage')['enabled']['storage'] == 1
                assert request(install)['memcheck'] == 'installed'
                assert not request(run)['ok']
                assert not request(remove)['ok']
                assert request('status')['memcheck'] == 'installed'
                assert proc.poll() is None

                if outcome == 'kill':
                    proc.kill()
                    proc.wait(timeout=3)
                else:
                    output, errors = proc.communicate(
                        b'S' if outcome == 'success' else b'E', timeout=3)
                    assert proc.returncode == 0 and not errors
                    assert json.loads(output)['ok'] == (outcome == 'success')
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait(timeout=3)

        # No persistent lockfile or stuck file lock after any exit path.
        assert request(run)['memory'] == [100, 50, 0, 0]
        assert request(remove)['memcheck'] == 'absent'
        assert request(install)['memcheck'] == 'installed'
    if sys.platform.startswith('linux'):
        assert request(run, b'R')['ok']
    assert request(remove)['memcheck'] == 'absent'
    print('PASS concurrent status, toggles, duplicate run/removal rejection, '
          'retry after success, failure and process termination')


with tempfile.TemporaryDirectory() as folder:
    libs = [] if sys.platform == 'darwin' else ['-lcrypto']
    subprocess.run(['cc', '-Wall', '-Werror', '-I', str(SOURCE), '-x', 'c',
                    '-', '-o', 'api', *libs], cwd=folder, input=HARNESS,
                   text=True, check=True)
    check(folder)
