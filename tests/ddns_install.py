"""P7 offline installer checks. Only a verified v6.18.2 executable is sent to
the disposable container as data. The executable is never started or published.
"""
import argparse
from pathlib import Path
import subprocess

import ddns_runtime


ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / 'out/ddns-eval'

PROBE = r"""
set -eu
umask 077
cd /tmp
cat > raw
echo "$1  raw" | sha256sum -c -
home=/tmp/test-center
dir=$home/ddns-go
client=$dir/client
stage=$dir/.client.stage

compile() {
    cc -std=c11 -Os -Wall -Wextra -Werror -I/src "$@" -lcrypto
}
# Compile production settings only. Never run the real-path build.
compile /installer.c -o production
compile '-DGS_HOME="/tmp/test-center"' /installer.c -o installer
compile '-DGS_HOME="/tmp/test-center"' -DGS_DDNS_RESERVE_KIB=1048576 /installer.c -o limited
if [ "$(id -u)" != 0 ]; then
    for action in install remove verify; do
        rc=0
        result=$(./installer "$action" < raw) || rc=$?
        test "$rc" = 1
        test "$result" = '{"ok":false,"error":"privilege"}'
    done
    test ! -e "$home"
    echo "PASS non-root refused"
    exit 0
fi

# Only the test build injects failures. All target files are in tmpfs.
cat > faults.c <<'C'
#define _GNU_SOURCE
#include <stdio.h>
#include <unistd.h>
#include <errno.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
static int is_fault(const char *s){return !strcmp(getenv("FAULT"),s);}
static ssize_t test_write(int fd,const void *data,size_t n){
    if(is_fault("write")){errno=ENOSPC;return -1;}
    if(is_fault("die")){
        if(write(fd,data,n/2)<0)abort();
        _exit(88);
    }
    return write(fd,data,n);
}
static int test_sync(int fd){
    struct stat st;
    if(fstat(fd,&st))return -1;
    if(S_ISREG(st.st_mode)&&is_fault("sync"))return -1;
    if(S_ISDIR(st.st_mode)&&is_fault("commit"))return -1;
    return fsync(fd);
}
static int test_rename(int a,const char *x,int b,const char *y){
    if(is_fault("rename")){errno=EIO;return -1;}
    return renameat(a,x,b,y);
}
#define write test_write
#define fsync test_sync
#define renameat test_rename
#define GS_HOME "/tmp/test-center"
#include "/installer.c"
C
compile faults.c -o fault
expect() {
    expected=$1; shift
    rc=0
    result=$("$@") || rc=$?
    case "$expected" in
        *:*) code=0; want="{\"ok\":true,\"state\":\"${expected%:*}\",\"changed\":${expected#*:}}" ;;
        *) code=1; want="{\"ok\":false,\"error\":\"$expected\"}" ;;
    esac
    if [ "$rc" != "$code" ] || [ "$result" != "$want" ]; then
        echo "expected $want, got $result (exit $rc)" >&2
        exit 1
    fi
}

expect usage ./installer
expect usage ./installer install /tmp/other
expect usage ./installer unknown
expect absent ./installer start
expect usage ./installer verify /tmp/other
expect absent ./installer verify
test ! -e "$home"
expect absent:false ./installer remove
expect invalid_payload ./installer install </dev/null
head -c 10879137 raw > bad
expect invalid_payload ./installer install < bad
cp raw bad
printf x >>bad
expect invalid_payload ./installer install < bad
cp raw bad
printf X | dd of=bad bs=1 count=1 conv=notrunc 2>/dev/null
expect invalid_payload ./installer install < bad
test ! -e "$home"
rm bad

# Never follow links or relax permissions to accommodate an unsafe tree.
mkdir protected
ln -s /tmp/protected "$home"
expect unsafe_directory ./installer install < raw
expect unsafe_directory ./installer verify
rm "$home"
mkdir -m 0755 "$home"
expect unsafe_directory ./installer install < raw
expect unsafe_directory ./installer verify
chmod 0700 "$home"
expect absent ./installer verify
test ! -e "$dir"
ln -s /tmp/protected "$dir"
expect unsafe_directory ./installer install < raw
expect unsafe_directory ./installer verify
rm "$dir"
mkdir -m 0755 "$dir"
expect unsafe_directory ./installer remove
expect unsafe_directory ./installer verify
chmod 0700 "$dir"
expect absent ./installer verify
test -z "$(ls -A "$dir")"
test -z "$(ls -A protected)"
printf 'untouched' > protected/other
chmod 0500 protected/other
for entry in "$stage" "$client"; do
    ln -s /tmp/protected/other "$entry"
    expect unsafe_file ./installer remove
    if [ "$entry" = "$client" ]; then expect unsafe_file ./installer verify; fi
    expect unsafe_file ./installer install < raw
    test -L "$entry"
    rm "$entry"
    ln protected/other "$entry"
    expect unsafe_file ./installer remove
    if [ "$entry" = "$client" ]; then expect unsafe_file ./installer verify; fi
    rm "$entry"
    mkfifo "$entry"
    expect unsafe_file ./installer remove
    if [ "$entry" = "$client" ]; then expect unsafe_file ./installer verify; fi
    rm "$entry"
done
test "$(cat protected/other)" = untouched
rmdir "$dir" "$home"
expect installed:true ./installer install < raw
cmp raw "$client"
test "$(stat -c '%u:%a' "$home")" = 0:700
test "$(stat -c '%u:%a' "$dir")" = 0:700
test "$(stat -c '%u:%a:%h' "$client")" = 0:500:1
before=$(stat -c '%i:%y' "$client")
expect installed:false ./installer install < raw
test "$(stat -c '%i:%y' "$client")" = "$before"
echo "PASS verified install, private permissions, no-op repeat, lengths, digest and links"

(
    exec 9<"$dir"
    flock -n 9
    expect busy ./installer install < raw
    expect busy ./installer remove
    expect busy ./installer verify
)
printf 'private data' > "$dir/config.yaml"
printf 'interrupted' > "$stage"
touch -a -t 200101010100 "$client"
before=$(stat -c '%i:%s:%a:%x:%y:%z' "$dir" "$client" "$stage" "$dir/config.yaml")
printf 'unread' > stdin-check
exec 7< stdin-check
expect verified:false ./installer verify <&7
test "$(cat <&7)" = unread
exec 7<&-
test "$(stat -c '%i:%s:%a:%x:%y:%z' "$dir" "$client" "$stage" "$dir/config.yaml")" = "$before"
test "$(cat "$stage")" = interrupted
rm "$stage"
chmod 0700 "$client"
expect unsafe_file ./installer verify
# Exercise corruption well beyond the first 16 KiB digest block.
printf changed | dd of="$client" bs=1 seek=10879131 conv=notrunc 2>/dev/null
chmod 0500 "$client"
test "$(stat -c %s "$client")" = 10879138
expect invalid_payload ./installer verify
echo "PASS root-only read-only verification, no stdin, locking, unsafe paths and same-size corruption"
rm "$client"
printf 'previous' > "$client"
expect unsafe_file ./installer install < raw
chmod 0500 "$client"
expect invalid_payload ./installer verify
expect space ./limited install < raw
for cause in write sync rename; do
    export FAULT=$cause
    expect write ./fault install < raw
    test ! -e "$stage"
    test "$(cat "$client")" = previous
done
rc=0
FAULT=die ./fault install < raw || rc=$?
test "$rc" = 88
test -f "$stage"
test "$(cat "$client")" = previous
exec 8<"$client"
expect installed:true ./installer install < raw
test "$(cat <&8)" = previous
exec 8<&-
test ! -e "$stage"
cmp raw "$client"
expect absent:true ./installer remove
export FAULT=commit
expect commit_unknown ./fault install < raw
cmp raw "$client"
expect installed:false ./installer install < raw
expect absent:true ./installer remove
expect absent:false ./installer remove
expect absent ./installer verify
test "$(cat "$dir/config.yaml")" = "private data"
test "$(ls -A "$dir")" = config.yaml
echo "PASS lock, reserve, failed write/sync/rename, interrupted stage, atomic replacement, commit uncertainty and removal"
"""


def run(binary, user):
    args = [
        'docker', 'create', '-i', '--pull=never', '--platform=linux/arm64',
        '--network=none', '--read-only', '--cap-drop=ALL', '--user=' + user,
        '--security-opt=no-new-privileges', '--pids-limit=48', '--memory=192m',
        '--tmpfs=/tmp:rw,exec,nosuid,nodev,size=80m,mode=1777',
        '-v', str(ROOT / 'tools/ddns_install.c') + ':/installer.c:ro',
        '-v', str(ROOT / 'src') + ':/src:ro',
        'gs7-dev:arm64', 'sh', '-ec', PROBE, 'probe', ddns_runtime.BINARY_SHA,
    ]
    cid = subprocess.check_output(args, text=True, timeout=15).strip()
    try:
        subprocess.run(['docker', 'start', '-ai', cid], input=binary,
                       check=True, timeout=45)
    finally:
        subprocess.run(['docker', 'rm', '-f', cid], check=True,
                       stdout=subprocess.DEVNULL, timeout=15)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path, nargs='?', default=CACHE / ddns_runtime.ARCHIVE)
    parser.add_argument('checksums', type=Path, nargs='?', default=CACHE / 'checksums.txt')
    args = parser.parse_args()
    client = ddns_runtime.executable(args.archive, args.checksums)
    for identity in ('65534:65534', '0:0'):
        run(client, identity)
