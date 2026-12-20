"""Exercise memrun.h timeout and reaping with fixed, local test inputs."""
from pathlib import Path
import subprocess
import tempfile


SOURCE = Path(__file__).resolve().parents[1]
# This standalone test binary accepts no arguments or external script input.
# Keep the target's package verification and HTTP surface untouched.
HARNESS = r'''
#include <assert.h>
#include <stdio.h>
#include <sys/resource.h>
#include "src/memrun.h"

static void check(const char *script, int success, int timeout) {
    int input[2], result;
    unsigned long values[4] = {0};
    sigset_t after;
    assert(pipe(input) == 0);
    assert(write(input[1], script, strlen(script)) == (ssize_t)strlen(script));
    close(input[1]);
    long long start = gs_mem_ms();
    result = gs_memrun(input[0], values);
    long long elapsed = gs_mem_ms() - start;
    close(input[0]);

    if (timeout) {
        /* Allow scheduler jitter while distinguishing the 5s test sleeper. */
        assert(elapsed >= 1400 && elapsed < 3500);
        printf("timeout after %lld ms\n", elapsed);
    }
    assert(result == (success ? 0 : -1));
    if (success) {
        assert(values[0] == 300 && values[1] == 150 &&
               values[2] == 50 && values[3] == 20);
    }
    /* 0 means a live child. A positive result means we reaped a zombie. */
    assert(waitpid(-1, NULL, WNOHANG) == -1 && errno == ECHILD);
    assert(sigprocmask(SIG_SETMASK, NULL, &after) == 0);
    assert(sigismember(&after, SIGCHLD) == 0);
    assert(sigismember(&after, SIGUSR1) == 1);
}

int main(void) {
    struct rlimit limit;
    sigset_t initial;
    assert(getrlimit(RLIMIT_NOFILE, &limit) == 0);
    if (limit.rlim_cur > 256) {
        limit.rlim_cur = 256;
        assert(setrlimit(RLIMIT_NOFILE, &limit) == 0);
    }
    sigemptyset(&initial);
    sigaddset(&initial, SIGUSR1);
    assert(sigprocmask(SIG_SETMASK, &initial, NULL) == 0);
    check("echo 300 150 50 20\n", 1, 0);
#ifdef __linux__
    /* Verify the exec'd shell, not just the pre-exec helper. */
    check("test \"$(id -u)\" -ne 0 && test \"$(id -g)\" -ne 0 && test \"$(ulimit -n)\" -le 32 && test \"$(ulimit -c)\" = 0 && "
          "test \"$(ulimit -f)\" = 0 && test \"$(ulimit -v)\" -le 32768 && "
          "grep -q '^NoNewPrivs:[[:space:]]*1$' /proc/self/status && echo 300 150 50 20\n", 1, 0);
    struct rlimit parent;
    assert(getrlimit(RLIMIT_NOFILE,&parent)==0 && parent.rlim_cur==limit.rlim_cur);
    pid_t probe=fork();
    assert(probe>=0);
    if(!probe){
        struct rlimit low={16,16};
        assert(!setrlimit(RLIMIT_NOFILE,&low));
        check("test \"$(ulimit -n)\" = 16 && echo 300 150 50 20\n", 1, 0);
        _exit(0);
    }
    int status;
    assert(waitpid(probe,&status,0)==probe && WIFEXITED(status) && WEXITSTATUS(status)==0);
#endif
    check("echo 300 150 50 20; exit 7\n", 0, 0);
    check("echo 300 150 50\n", 0, 0);
    check("printf '%100d' 1\n", 0, 0);
    /* Both the output poll and the post-EOF wait must be bounded. */
    check("exec /bin/sleep 5\n", 0, 1);
    check("echo 300 150 50 20; exec /bin/sleep 5 >&-\n", 0, 1);
    check("echo 300 150 50 20\n", 1, 0);
    return 0;
}
'''

with tempfile.TemporaryDirectory() as folder:
    subprocess.run(['cc', '-Wall', '-Werror', '-I', str(SOURCE), '-x', 'c',
                    '-', '-o', 'runner'], cwd=folder, input=HARNESS,
                   text=True, check=True)
    subprocess.run(['./runner'], cwd=folder, check=True, timeout=12)
    print('PASS output validation, timeout before/after EOF, direct child '
          'reaping, signal mask restoration and retry')
