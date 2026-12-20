"""Run the SmartDNS installer only in an offline ARM64 tmpfs fixture."""
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
IMAGE = 'gs7-dev:arm64'
BASE = ['docker', 'run', '--rm', '--pull=never', '--network=none', '--read-only',
        '--platform=linux/arm64', '--cap-drop=ALL', '--security-opt=no-new-privileges']


def zlib_headers():
    """Older cached images have libz but need two read-only SDK headers."""
    volume = os.environ.get('GS7_VOLUME', 'gs7-58624-validation')
    if subprocess.run(['docker', 'volume', 'inspect', volume], stdout=subprocess.DEVNULL,
                      stderr=subprocess.DEVNULL, timeout=30).returncode:
        return b''
    path = '/work/src/asuswrt/release/src-mtk-7988_7990/router/zlib'
    return subprocess.check_output([
        *BASE, '--mount', f'type=volume,source={volume},target=/work,readonly',
        IMAGE, 'tar', 'chf', '-', '-C', path, 'zlib.h', 'zconf.h'], timeout=120)


TEST = r"""
set -eu
umask 077
cd /tmp
test "$(uname -m)" = aarch64
test "$(awk -F: 'NR>2{gsub(/ /,"",$1); print $1}' /proc/net/dev)" = lo
if test ! -e /usr/include/zlib.h; then tar -xof -; fi
build() {
    cc -std=c11 -Wall -Wextra -Werror -Os -I/tmp -I/src "$@" -lcrypto -l:libz.so.1
}
build /smart_install.c -o production
build '-DGS_HOME="/tmp/home"' /smart_install.c -o ctl
cat > faults.c <<'C'
#define _GNU_SOURCE
#include <unistd.h>
#include <sys/statvfs.h>
#include <errno.h>
#include <fcntl.h>
#include <string.h>
#include <sys/syscall.h>
static int injected_sync(int fd) {
    static int n;
    ++n;
    if (n==1 && !access("early",F_OK)) { errno=EIO;return -1; }
    if (n==2 && !access("journal",F_OK)) { errno=EIO;return -1; }
    if (n==5 && !access("crash",F_OK)) _exit(99);
    if (n==8 && !access("exchange",F_OK)) _exit(99);
    if (n==3 && !access("retire",F_OK)) _exit(99);
    if (n==5 && !access("fail",F_OK)) { errno=EIO;return -1; }
    if (n==8 && !access("late",F_OK)) { errno=EIO;return -1; }
    return fsync(fd);
}
static int injected_space(int fd,struct statvfs *fs) {
    if (fstatvfs(fd,fs)) return -1;
    if (!access("low",F_OK)) fs->f_bavail=1;
    return 0;
}
static ssize_t interrupted_write(int fd,const void *data,size_t n) {
    if (n>1048576 && !access("partial",F_OK)) {
        if (write(fd,data,12345)!=12345) _exit(98);
        _exit(99);
    }
    return write(fd,data,n);
}
static int interrupted_unlink(int dir,const char *name,int flags) {
    int rc=unlinkat(dir,name,flags);
    if (!rc && !strcmp(name,"smartdns") && !access("erase",F_OK)) _exit(99);
    return rc;
}
static int exchange_check(long call,int a,const char *b,int c,const char *d,int flag) {
    if (flag==2 && !access("unsupported",F_OK)) { errno=EINVAL;return -1; }
    return syscall(call,a,b,c,d,flag);
}
#define syscall exchange_check
#define write interrupted_write
#define unlinkat interrupted_unlink
#define fsync injected_sync
#define fstatvfs injected_space
#include "/smart_install.c"
C
build '-DGS_HOME="/tmp/home"' faults.c -o faults
expect() {
    expected=$1; field=$2; shift 2
    rc=0
    result=$("$@") || rc=$?
    if [ "$rc" != "$expected" ]; then echo "expected $expected got $rc $result ($*)" >&2; exit 1; fi
    if [ "$rc" = 0 ]; then key=state;ok=true; else key=error;ok=false;fi
    test "$result" = "{\"ok\":$ok,\"$key\":\"$field\"}"
}
dest=home/smartdns
stage=home/.smartdns-stage
retired=home/.smartdns-retired
journal=home/.smartdns-transaction
crash_at() {
    touch "$1"
    rc=0
    ./faults "$2" </bundle || rc=$?
    test "$rc" = 99
    rm "$1"
    test -f "$journal"
}
clean() {
    test ! -e "$stage"
    test ! -e "$retired"
    test ! -e "$journal"
    test "$(cat home/prefs)" = protected
}
expect 2 usage ./ctl install /bundle
expect 2 usage ./ctl start
expect 3 absent ./ctl check
expect 0 absent ./ctl remove
expect 1 invalid_payload ./ctl install </dev/null
head -c 9216267 /bundle | expect 1 invalid_payload ./ctl install
(cat /bundle; printf X) | expect 1 invalid_payload ./ctl install
(printf X; tail -c +2 /bundle) | expect 1 invalid_payload ./ctl install
test ! -e home
ln -s /tmp home
expect 1 unsafe ./ctl install </bundle
rm home
mkdir home
echo protected >home/prefs
( exec 9<home; flock -n 9; expect 4 busy ./ctl install </bundle )
touch low
expect 1 space ./faults install </bundle
rm low
for fault in early journal; do
    touch "$fault"
    expect 1 stage ./faults install </bundle
    rm "$fault"
    clean
done
touch fail
expect 1 write ./faults install </bundle
rm fail
test "$(ls -A home)" = prefs
# An unfamiliar object at any reserved path must never be removed.
for path in "$stage" "$retired" "$journal"; do
    mkdir "$path"
    echo protect >"$path/foreign"
    expect 1 cleanup ./ctl install </bundle
    test "$(cat "$path/foreign")" = protect
    rm "$path/foreign"; rmdir "$path"
    ln -s prefs "$path"
    expect 1 cleanup ./ctl remove
    test -L "$path"; rm "$path"
done
mkdir home/.smartdns-install-42
echo preserve >home/.smartdns-install-42/foreign
crash_at partial install
test "$(stat -c %s "$stage/smartdns")" = 12345
expect 3 absent ./ctl check
test ! -e "$dest"
expect 1 cleanup ./ctl remove
# With no approved payload an interrupted prefix must be retained.
test "$(stat -c %s "$stage/smartdns")" = 12345
expect 0 installed ./ctl install </bundle
clean
expect 0 absent ./ctl remove
crash_at crash install
test -d "$stage"
expect 3 absent ./ctl check
test ! -e "$dest"
echo keep >"$stage/foreign"
expect 1 cleanup ./ctl install </bundle
test -f "$stage/smartdns"
rm "$stage/foreign"
ln "$stage/libc.so" link
expect 1 cleanup ./ctl remove
test -f "$stage/smartdns"
rm link
mv "$stage/libgcc_s.so.1" saved
ln -s /tmp/home/prefs "$stage/libgcc_s.so.1"
expect 1 cleanup ./ctl install </bundle
test -f "$stage/smartdns"
rm "$stage/libgcc_s.so.1"
mv saved "$stage/libgcc_s.so.1"
mv "$journal" saved
echo invalid >"$journal"
expect 1 cleanup ./ctl remove
test -f "$stage/smartdns"
rm "$journal"; mv saved "$journal"
expect 0 installed ./ctl install </bundle
expect 0 verified ./ctl check
expect 1 exists ./ctl install </bundle
expect 1 unsafe ./ctl repair </bundle
clean
test "$(ls -A "$dest" | wc -l)" -eq 3
test "$(stat -c '%u:%a' "$dest")" = 0:700
test "$(stat -c '%u:%a:%s:%h' "$dest/smartdns")" = 0:500:5714720:1
test "$(stat -c '%u:%a:%s:%h' "$dest/libc.so")" = 0:500:937808:1
test "$(stat -c '%u:%a:%s:%h' "$dest/libgcc_s.so.1")" = 0:400:452640:1
"$dest/libc.so" --library-path "$dest" "$dest/smartdns" -v 2>&1 | grep -F '1.2026.11.20-0147'
( exec 9<"$dest"; flock -s -n 9; expect 4 busy ./ctl remove; expect 0 verified ./ctl check )
( exec 9<"$dest"; flock -n 9; expect 4 busy ./ctl check; expect 4 busy ./ctl remove )
echo keep >"$dest/unknown"
expect 1 unsafe ./ctl check
expect 1 unsafe ./ctl remove
expect 1 unsafe ./ctl repair </bundle
test "$(cat "$dest/unknown")" = keep
rm "$dest/unknown"
for f in smartdns libc.so libgcc_s.so.1; do
    path=$dest/$f
    mode=$(stat -c %a "$path")
    chmod 0600 "$path"
    expect 1 unsafe ./ctl check
    chmod "$mode" "$path"
    ln "$path" link
    expect 1 unsafe ./ctl remove
    rm link
    mv "$path" original
    ln -s /tmp/original "$path"
    expect 1 unsafe ./ctl check
    expect 1 unsafe ./ctl remove
    rm "$path"
    mkfifo "$path"
    expect 1 unsafe ./ctl check
    rm "$path"
    (printf X; tail -c +2 original) >"$path"
    chmod "$mode" "$path"
    expect 5 repairable ./ctl check
    expect 1 unsafe ./ctl remove
    expect 0 repaired ./ctl repair </bundle
    expect 0 verified ./ctl check
    cmp original "$path"; rm original
    clean
done
damage() {
    chmod 0600 "$dest/libgcc_s.so.1"
    printf X | dd of="$dest/libgcc_s.so.1" bs=1 count=1 conv=notrunc 2>/dev/null
    chmod 0400 "$dest/libgcc_s.so.1"
    expect 5 repairable ./ctl check
}
damage
mkdir "$stage"
expect 1 unsafe ./ctl check
rmdir "$stage"
cp "$dest/libc.so" original
chmod 0600 "$dest/libc.so"
printf X | dd of="$dest/libc.so" bs=1 count=1 conv=notrunc 2>/dev/null
chmod 0500 "$dest/libc.so"
expect 1 unsafe ./ctl check
expect 1 unsafe ./ctl repair </bundle
mv original "$dest/libc.so"; chmod 0500 "$dest/libc.so"
( exec 9<"$dest"; flock -s -n 9; expect 4 busy ./ctl repair </bundle )
expect 1 invalid_payload ./ctl repair </dev/null
before=$(stat -c %i "$dest")
touch unsupported
expect 1 publish ./faults repair </bundle
rm unsupported
test "$(stat -c %i "$dest")" = "$before"
expect 5 repairable ./ctl check
clean
crash_at crash repair
test "$(stat -c %i "$dest")" = "$before"
expect 5 repairable ./ctl check
expect 0 repaired ./ctl repair </bundle
expect 0 verified ./ctl check
clean
damage
before=$(stat -c %i "$dest")
crash_at exchange repair
test "$(stat -c %i "$stage")" = "$before"
expect 0 verified ./ctl check
expect 0 repaired ./ctl repair </bundle
clean
crash_at retire remove
test ! -e "$dest"
test -f "$retired/smartdns"
expect 3 absent ./ctl check
mv "$retired/libc.so" original
cp original "$retired/libc.so"; chmod 0500 "$retired/libc.so"
expect 1 cleanup ./ctl remove
test -f "$retired/smartdns"
mv original "$retired/libc.so"
expect 0 absent ./ctl remove
clean
expect 0 installed ./ctl install </bundle
crash_at erase remove
test ! -e "$retired/smartdns"
test -f "$retired/libc.so"
expect 0 absent ./ctl remove
clean
touch late
expect 1 commit_unknown ./faults install </bundle
rm late
expect 0 verified ./ctl check
expect 0 installed ./ctl install </bundle
clean
expect 0 absent ./ctl remove
clean
test "$(cat home/.smartdns-install-42/foreign)" = preserve
echo 'PASS registered stage and retired cleanup, partial writes, repair, unsupported exchange and crash replay'
echo 'PASS SmartDNS ARM64 install, version, locks, archive bounds, tamper, interruption and uninstall'
"""


if __name__ == '__main__':
    archive = ROOT / 'plugins/smartdns/.local/smartdns.tar.gz'
    if not archive.is_file() or archive.is_symlink():
        raise SystemExit('Expected official Release48.5 archive at ' + str(archive))
    cmd = [*BASE, '-i', '--init', '--pids-limit=48', '--memory=128m',
           '--tmpfs=/tmp:rw,exec,nosuid,nodev,size=64m,mode=1777',
           '-v', f'{ROOT}/src/smart_files.h:/src/smart_files.h:ro',
           '-v', f'{ROOT}/tools/smart_install.c:/smart_install.c:ro',
           '-v', f'{archive}:/bundle:ro', IMAGE, 'sh', '-ec', TEST]
    subprocess.run(cmd, input=zlib_headers(), check=True, timeout=120)
