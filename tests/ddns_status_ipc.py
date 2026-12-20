"""Exercise the real center request path with isolated fake Unix peers on ARM64."""
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
PROBE = r"""
umask 077
test "$(uname -m)" = aarch64
test "$(awk -F: 'NR>2{gsub(/ /,"",$1); print $1}' /proc/net/dev)" = lo
ulimit -n 512
cc -Wall -Werror -std=c11 -Os -I/src /probe.c -Wl,--wrap=fork,--wrap=connect -lcrypto -o /tmp/probe
cc -Wall -Wextra -Werror -std=c11 -Os -I/src /wait.c -Wl,--wrap=ppoll -lcrypto -o /tmp/wait
/tmp/wait
exec /tmp/probe
"""

if __name__ == '__main__':
    args = ['docker', 'create', '--init', '--pull=never', '--platform=linux/arm64',
            '--network=none', '--read-only', '--cap-drop=ALL', '--cap-add=SETUID',
            '--cap-add=SETGID', '--security-opt=no-new-privileges', '--pids-limit=24',
            '--memory=128m', '--tmpfs=/tmp:rw,exec,nosuid,nodev,size=16m,mode=1777',
            '-v', str(ROOT/'src')+':/src:ro',
            '-v', str(ROOT/'tools/ddns_install.c')+':/ddns_install.c:ro',
            '-v', str(ROOT/'tests/ddns_wait.c')+':/wait.c:ro',
            '-v', str(Path(__file__).resolve().with_suffix('.c'))+':/probe.c:ro',
            'gs7-dev:arm64', 'sh', '-ec', PROBE]
    cid = subprocess.check_output(args, text=True, timeout=30).strip()
    try:
        subprocess.run(['docker', 'start', '-a', cid], check=True, timeout=35)
    finally:
        subprocess.run(['docker', 'rm', '-f', cid], check=True, stdout=subprocess.DEVNULL)
