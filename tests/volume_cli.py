"""Manual volume CLI tests. No physical storage, mounts or swap syscalls.
Compile the unmodified CLI but run only a mocked variant in isolated tmpfs.
"""
from pathlib import Path
import subprocess
import base64
import tarfile

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = r"""
set -eu
cd /work
umask 077
mnt=/tmp/mnt/fixture
dev=$(awk '$5=="/tmp/mnt/fixture"{print $3}' /proc/self/mountinfo)
test -n "$dev"
token=synthetic-volume-223344
cc -std=c11 -Wall -Wextra -Werror -Os -DGS_VOLUME_CLI=1 -I/src /volume_probe.c -lcrypto -o production
cat > test.c <<'C'
#define _GNU_SOURCE
#include <unistd.h>
#include <sys/swap.h>
#include <sys/statvfs.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>
static int flag(const char *name){ return !access(name,F_OK); }
static FILE *mock_fopen(const char *path,const char *mode) {
    if (!strcmp(path,"/proc/self/mountinfo")) path="mountinfo";
    if (!strcmp(path,"/proc/swaps")) {
        static int queries;
        path="swaps";
        if (++queries==2) {
            if (flag("swap_change")) path="swaps-alternate";
            if (flag("swap_lost")) unlink("mountinfo");
        }
    }
    if (!strcmp(path,"/proc/meminfo")) path="meminfo";
    return fopen(path,mode);
}
static ssize_t mock_link(const char *path,char *buf,size_t n) {
    if (strncmp(path,"/sys/dev/block/",15)) abort();
    const char *value=flag("internal")?"../../devices/platform/block/sda/sda1":
        "../../devices/platform/usb1/1-1/host0/target0/block/sda/sda1";
    if (n<=strlen(value)) abort();
    strcpy(buf,value);
    return (ssize_t)strlen(value);
}
static int mock_call(const char *path,int active) {
    char buf[256];
    ssize_t n=readlink(path,buf,sizeof(buf));
    if (n<0 || (size_t)n>=sizeof(buf)) abort();
    buf[n]=0;
    if (strcmp(buf,"/tmp/mnt/fixture/gs7-plugins/gs7-swap/swap-v1")) abort();
    FILE *f=fopen("calls","a");
    fprintf(f,"%d\n",active);
    fclose(f);
    if (flag("fail")) return -1;
    f=fopen("swaps","w");
    fprintf(f,"Filename Type Size Used Priority\n");
    if (active) fprintf(f,"%s file 16380 1 -2\n",buf);
    return fclose(f);
}
static int mock_off(const char *path){return mock_call(path,0);}
static int mock_on(const char *path,int flags){if (flags) abort(); return mock_call(path,1);}
static int mock_stat(int fd,struct statvfs *s){
    static int samples;
    if (flag("slow")) sleep(5);
    if (++samples==2 && flag("drop")) unlink("mountinfo");
    if (samples==2 && flag("relabel")) {
        FILE *f=fopen("/tmp/mnt/fixture/.gs7-volume-id","w");
        if (!f || fputs("synthetic-changed-223344\n",f)<0 || fclose(f)) abort();
    }
    if (fstatvfs(fd,s)) return -1;
    if (flag("fixed")) {
        s->f_frsize=4096;
        s->f_blocks=40000;
        s->f_bavail=30864;
    }
    if (flag("lowspace")) s->f_bavail=1;
    if (flag("readonly")) s->f_flag|=ST_RDONLY;
    if (flag("overflow")) s->f_bavail=s->f_blocks=(unsigned long long)-1;
    return 0;
}
#ifdef DIAG_TEST
#include <fcntl.h>
/* Test only the explicit fallback when anonymous staging isn't supported. */
#define openat(dir,path,flags,...) \
    (((flags)&O_TMPFILE)==O_TMPFILE && flag("noanon") ? (errno=EOPNOTSUPP,-1) : \
        openat(dir,path,flags,##__VA_ARGS__))
#endif
#ifdef REGISTRATION_TEST
static int registration_link(int oldfd,const char *from,int dir,const char *to,int flags) {
    if (flag("racing_marker")) {
        FILE *f=fopen("/tmp/mnt/fixture/.gs7-volume-id","wx");
        if (!f || fputs("concurrent-token-123456\n",f)<0 || fclose(f)) abort();
    }
    return linkat(oldfd,from,dir,to,flags);
}
static int registration_sync(int fd) {
    static int n;
    n++;
    if (flag("crash")) _exit(3);
    if (flag("sync_fail") || (flag("late_fail") && n==2)) return -1;
    if (flag("remove_mount") && n==1) unlink("mountinfo");
    if (flag("late_data") && n==1) {
        FILE *f=fopen("/tmp/mnt/fixture/private","wx");
        if (!f || fputs("preserve me",f)<0 || fclose(f)) abort();
    }
    return fsync(fd);
}
#define linkat registration_link
#define fsync registration_sync
#endif
#define fstatvfs mock_stat
#define fopen mock_fopen
#define readlink mock_link
#define swapon mock_on
#define swapoff mock_off
#define GS_VOLUME_CLI 1
#include "/volume_probe.c"
C
cc -std=c11 -Wall -Wextra -Werror -Os -I/src test.c -lcrypto -o fixture
expect() {
    wanted=$1; shift
    rc=0
    result=$(./fixture "$@") || rc=$?
    if [ "$wanted" != "$rc" ]; then
        echo "expected $wanted got $rc for $1: $result" >&2
        exit 1
    fi
    if [ "$rc" = 0 ]; then echo "$result" | grep -q '"ok":true'
    else echo "$result" | grep -q '"ok":false'; fi
}
run() {
    code=$1; action=$2; shift 2
    expect "$code" "$action" "$mnt" "$dev" "$token" "$@"
}
if [ "$(id -u)" != 0 ]; then
    expect 1 status
    run 1 swap-info
    expect 1 devices
    expect 1 candidates
    expect 1 register "$mnt" "$dev" 1
    run 1 swap-prepare 16
    run 1 prepare demo 1 1
    echo 'PASS unprivileged operations refused'
    exit 0
fi
echo 'Filename Type Size Used Priority' >swaps
echo 'MemAvailable: 1048576 kB' >meminfo
expect 0 status
echo "$result" | grep -q '"activeSwaps":0'
echo "$result" | grep -q '"memAvailableKiB":1048576'
test -z "$(ls -A "$mnt")"
marker=$mnt/.gs7-volume-id
base=$mnt/gs7-plugins
plugin=$base/demo
awk '$5=="/tmp/mnt/fixture"' /proc/self/mountinfo >mountinfo
printf '%s\n' "$token" >"$marker"
run 1 prepare demo 1 1
sed 's/ - tmpfs / - ext4 /' mountinfo >ext4
cp ext4 mountinfo
touch internal
run 1 prepare demo 1 1
rm internal
expect 1 prepare "$mnt" '9:999' "$token" demo 1 2
expect 1 prepare "$mnt" "$dev" different-token-22222 demo 1 2
expect 2 prepare /mnt/fixture "$dev" "$token" demo 1 2
run 2 prepare ../demo 1 2
run 2 prepare gs7-swap 1 2
run 1 prepare demo 1 134217728
run 1 check demo 1 1
test ! -e "$base"
mv "$marker" saved 2>/dev/null || exit 1
ln -s /work/saved "$marker"
run 1 prepare demo 1 1
rm "$marker"
cp saved "$marker"
ln -s /work "$base"
run 1 prepare demo 1 1
rm "$base"
touch drop
run 1 prepare demo 1 1
test ! -e "$base"
rm drop
cp ext4 mountinfo
touch slow
run 124 prepare demo 1 1
rm slow
test ! -e "$base"
(
    exec 9<"$mnt"; flock -n 9
    run 4 prepare demo 1 1
)
run 0 prepare demo 1 1
run 0 prepare demo 1 1
test "$(stat -c %u:%a "$plugin")" = 0:700
run 0 check demo 1 1
echo 'keep' >"$plugin/data"
run 5 remove-empty demo
test "$(cat "$plugin/data")" = keep
rm "$plugin/data"
run 0 remove-empty demo
run 0 remove-empty demo
ln -s /work "$plugin"
run 1 prepare demo 1 1
run 1 remove-empty demo
test -L "$plugin"
rm "$plugin"
test "$(cat "$marker")" = "$token"
echo 'PASS no automatic setup, USB identity, permissions, lock, timeout, late mount loss and empty-only removal'

dir=$base/gs7-swap
file=$dir/swap-v1
info(){
    ./fixture swap-info "$mnt" "$dev" "$token" >actual
    printf '{"ok":true,"state":"%s","sizeMiB":%s}\n' "$1" "$2" >expected
    cmp expected actual
}
header='Filename Type Size Used Priority'
run 2 swap-info 16
expect 1 swap-info "$mnt" "$dev" wrong-volume-00999
expect 1 swap-info "$mnt" 8:999999 "$token"
info absent 0
test ! -e "$dir"
(
    exec 9<"$mnt"; flock -n 9
    run 4 swap-info
)
touch readonly; run 1 swap-info; rm readonly
touch internal; run 1 swap-info; rm internal
touch drop; run 1 swap-info; rm drop; cp ext4 mountinfo
echo "$file file 16380 0 -2" >>swaps
run 3 swap-info
test ! -e "$dir"
echo "$header" >swaps
run 2 swap-prepare 17
run 1 swap-prepare 128
test ! -e "$dir"
run 0 swap-prepare 16
touch -a -t 200001010000 "$file"
access=$(stat -c '%X:%Y:%Z:%i' "$file")
info inactive 16
test "$(stat -c '%X:%Y:%Z:%i' "$file")" = "$access"
for row in "$file file" "$file file 16380" "$file\\040(deleted) file 16380 0 -2" "$file file 16384 0 -2" "$file partition 16380 0 -2" "$file file 16380 16384 -2" "$file file 16380 0 x" "$file file 16380 0 -2 extra" 'not a row'; do
    printf '%s\n%s\n' "$header" "$row" >swaps
    run 3 swap-info
done
printf '%s\n%s\n%s\n' "$header" "$file file 16380 0 -2" "$file file 16380 0 -2" >swaps
run 3 swap-info
printf '%s\n%s' "$header" "$file file 16380 0 -2" >swaps
run 3 swap-info
echo 'Filename Type Size' >swaps
run 3 swap-info
printf '%s\n%s\n' "$header" "$file file 16380 0 -2" >swaps-alternate
echo "$header" >swaps
touch swap_change; run 6 swap-info; rm swap_change
touch swap_lost; run 6 swap-info; rm swap_lost; cp ext4 mountinfo
echo '/dev/zram0 partition 32768 0 5' >>swaps
info inactive 16
echo "$header" >swaps
test "$(stat -c %u:%a:%s "$file")" = 0:600:16777216
test "$(stat -c %b "$file")" -ge 32768
test "$(dd if="$file" bs=1 skip=4086 count=10 2>/dev/null)" = SWAPSPACE2
run 1 swap-prepare 16
run 1 swap-on 32
mv "$file" "$file.orig"
info absent 0
mkfifo "$file"
run 1 swap-info
rm "$file"
ln -s "$file.orig" "$file"
run 1 swap-info
run 1 swap-on 16
run 1 swap-remove 16
rm "$file"
dd if="$file.orig" of="$file" bs=4096 count=1 2>/dev/null
truncate -s 16777216 "$file"
run 1 swap-info
run 1 swap-on 16
run 1 swap-remove 16
rm "$file"
mv "$file.orig" "$file"
chmod 0644 "$file"
run 1 swap-info
run 1 swap-on 16
chmod 0600 "$file"
mv "$file" "$file.orig"
echo malformed >"$file"
run 1 swap-info
mv "$file.orig" "$file"
ln "$file" "$dir/link"
run 1 swap-info
run 1 swap-on 16
rm "$dir/link"
printf X | dd of="$file" bs=1 seek=4086 count=1 conv=notrunc 2>/dev/null
run 1 swap-info
run 1 swap-on 16
run 1 swap-remove 16
printf S | dd of="$file" bs=1 seek=4086 count=1 conv=notrunc 2>/dev/null
test ! -e calls
touch fail
run 9 swap-on 16
rm fail
run 0 swap-on 16
info active 16
run 7 swap-on 16
run 7 swap-remove 16
echo 'MemAvailable: 81920 kB' >meminfo
run 8 swap-off 16
test "$(wc -l <calls)" = 2
test -f "$file"
echo 'MemAvailable: 81921 kB' >meminfo
run 0 swap-off 16
info inactive 16
echo '/other file 10000 0 0' >>swaps
run 7 swap-remove 16
echo 'Filename Type Size Used Priority' >swaps
run 0 swap-remove 16
test ! -e "$file"
info absent 0
# Additional supported sizes on a second, larger disposable tmpfs only.
(
    mnt=/tmp/mnt/disk1
    dev=$(awk -v disk="$mnt" '$5==disk{print $3}' /proc/self/mountinfo)
    awk -v disk="$mnt" '$5==disk' /proc/self/mountinfo | sed 's/ - tmpfs / - ext4 /' >mountinfo
    token=$token-1
    file=$mnt/gs7-plugins/gs7-swap/swap-v1
    for mib in 32 64 128; do
        run 0 swap-prepare "$mib"
        info inactive "$mib"
        printf '%s\n%s\n' "$header" "$file file $((mib*1024-4)) 0 -2" >swaps
        info active "$mib"
        echo "$header" >swaps
        run 0 swap-remove "$mib"
        info absent 0
    done
)
cp ext4 mountinfo
echo 'PASS swap-info exact sizes, no changes, missing, stale entries, ambiguous tables and late loss'
test "$(cat calls)" = "$(printf '1\n1\n0')"
test "$(cat "$marker")" = "$token"
echo 'PASS mock-only swap, reserve, bounded file, holes, links, active removal refusal, low memory and syscall failure'
"""

DEVICES = r"""
# Explicitly list only already marked, rw USB filesystem roots.
expect 2 devices ignored
empty='{"ok":true,"state":"ready","devices":[]}'
none() {
    expect 0 devices
    test "$result" = "$empty"
}
single() {
    expected=$(printf '{"ok":true,"state":"ready","devices":[{"label":"fixture","device":"%s","marker":"%s","freeKiB":%s}]}\n' "$dev" "$token" "$1")
    ./fixture devices >actual
    printf '%s\n' "$expected" >expected
    cmp expected actual
}
rm mountinfo
expect 3 devices
: >mountinfo
none
cp ext4 mountinfo
rmdir "$base"
touch fixed
single 123456
test ! -e "$base"
# Only a private, empty root with the selected mount ID may be registered.
id=$(awk '{print $1}' ext4)
enroll() { expect "$1" register "$mnt" "$dev" "$id"; }
unlisted() {
    expect 0 candidates
    test "$result" = "$empty"
}
eligible() {
    ./fixture candidates >actual
    printf '{"ok":true,"state":"ready","devices":[{"label":"fixture","device":"%s","mountId":%s,"freeKiB":123456}]}\n' "$dev" "$id" >expected
    cmp expected actual
}
expect 2 candidates ignored
for invalid in 0 01 4294967296 +-1 15/0; do expect 2 register "$mnt" "$dev" "$invalid"; done
expect 2 register "/tmp/mnt/../fixture" "$dev" "$id"
unlisted
enroll 1
test "$(cat "$marker")" = "$token"
rm "$marker"
eligible
none
test -z "$(ls -A "$mnt")"
expect 1 register "$mnt" "$dev" "$((id+1))"
expect 1 register "$mnt" '8:99999' "$id"
(
    exec 9<"$mnt"; flock -n 9
    unlisted
    enroll 4
)
for fault in internal readonly overflow; do
    touch "$fault"
    unlisted
    enroll 1
    rm "$fault"
done
for variant in 's| - ext4 | - tmpfs |' 's| rw,| ro,|g' 's| / /tmp| /other /tmp|'; do
    sed "$variant" ext4 >mountinfo
    unlisted
    enroll 1
done
for cover in /tmp/mnt/fixture /tmp/mnt/fixture/nested /tmp/mnt/alias; do
    cp ext4 mountinfo
    sed "s|/tmp/mnt/fixture |$cover |" ext4 >>mountinfo
    unlisted
    enroll 1
done
cp ext4 mountinfo
chmod 0755 "$mnt"; unlisted; enroll 1; test "$(stat -c %a "$mnt")" = 755; chmod 0700 "$mnt"
touch "$mnt/.hidden"; unlisted; enroll 1; rm "$mnt/.hidden"
ln -s /work "$mnt/lost+found"; unlisted; enroll 1; rm "$mnt/lost+found"
mkdir "$mnt/lost+found"
touch "$mnt/lost+found/data"; unlisted; enroll 1; rm "$mnt/lost+found/data"
chmod 0755 "$mnt/lost+found"; unlisted; enroll 1; chmod 0700 "$mnt/lost+found"
eligible
for fault in drop remove_mount sync_fail crash; do
    touch "$fault"
    if [ "$fault" = crash ]; then enroll 3; else enroll 1; fi
    rm "$fault"
    cp ext4 mountinfo
    test "$(ls -A "$mnt")" = lost+found
done
touch late_data; enroll 1; rm late_data
test "$(cat "$mnt/private")" = 'preserve me'
rm "$mnt/private"
touch racing_marker; enroll 1; rm racing_marker
test "$(cat "$marker")" = concurrent-token-123456
rm "$marker"
touch late_fail; enroll 6; rm late_fail
test "$result" = '{"ok":false,"error":"uncertain"}'
grep -Eq '^[a-f0-9]{32}$' "$marker"
before=$(cat "$marker")
enroll 1
test "$(cat "$marker")" = "$before"
rm "$marker"
enroll 0
test "$result" = '{"ok":true,"state":"ready"}'
grep -Eq '^[a-f0-9]{32}$' "$marker"
test "$(stat -c '%u:%a:%s:%h' "$marker")" = 0:600:33:1
test "$(cat "$marker")" != "$before"
unlisted
oldtoken=$token; token=$(cat "$marker")
single 123456
token=$oldtoken
rm "$marker"
rmdir "$mnt/lost+found"
# Simultaneous requests must publish exactly once.
(./fixture register "$mnt" "$dev" "$id" >one || :) &
worker=$!
./fixture register "$mnt" "$dev" "$id" >two || :
wait "$worker"
test "$(cat one two | grep -c '"ok":true')" = 1
test "$(cat one two | grep -c '"ok":false')" = 1
grep -Eq '^[a-f0-9]{32}$' "$marker"
test "$(ls -A "$mnt")" = .gs7-volume-id
rm "$marker"; printf '%s\n' "$token" >"$marker"
echo 'PASS candidates and explicit registration: empty private root, identity, exclusive lock, races, atomicity, fsync, anonymous cleanup'
for fault in internal readonly overflow; do
    touch "$fault"
    none
    rm "$fault"
done
(
    exec 9<"$mnt"; flock -n 9
    none
)
for mode in 0755 0777; do
    chmod "$mode" "$mnt"
    none
done
chmod 0700 "$mnt"
for malformed in short 'bad marker-with-space' 'invalid-string-"json' 'bad/markerpath-223344'; do
    printf '%s\n' "$malformed" >"$marker"
    none
done
printf '%s\0extra\n' "$token" >"$marker"; none
printf '%s\nextra\n' "$token" >"$marker"; none
printf '%s' "$token" >"$marker"; none
printf '%s\n' "$token" >"$marker"
chmod 0644 "$marker"; none
chmod 0600 "$marker"
ln "$marker" "$mnt/second"; none; rm "$mnt/second"
mv "$marker" "$mnt/other"; none
ln -s other "$marker"; none; rm "$marker"
mv "$mnt/other" "$marker"
for variant in 's| - ext4 | - tmpfs |' 's| rw,| ro,|g' 's| / /tmp| /other /tmp|' 's|/mnt/|/mnt/../|' 's|/mnt/fixture|/mnt/fixture/child|'; do
    sed "$variant" ext4 > mountinfo
    none
done
cat ext4 ext4 > mountinfo
none
cp ext4 mountinfo
sed 's|/mnt/fixture |/mnt/fixture/gs7-plugins/demo |' ext4 >>mountinfo
none
cp ext4 mountinfo
touch drop
none
rm drop
cp ext4 mountinfo
touch relabel
none
rm relabel
printf '%s\n' "$token" >"$marker"
touch slow
expect 124 devices
test "$result" = '{"ok":false,"error":"timeout"}'
rm slow
single 123456
# Include a ninth marked volume and confirm the stream is capped at eight.
printf '{"ok":true,"state":"ready","devices":[{"label":"fixture","device":"%s","marker":"%s","freeKiB":123456}' "$dev" "$token" >expected
for i in 1 2 3 4 5 6 7 8; do
    disk=/tmp/mnt/disk$i
    printf '%s\n' "$token-$i" >"$disk/.gs7-volume-id"
    diskdev=$(awk -v disk="$disk" '$5==disk{print $3}' /proc/self/mountinfo)
    awk -v disk="$disk" '$5==disk' /proc/self/mountinfo | sed 's/ - tmpfs / - ext4 /' >>mountinfo
    if [ "$i" -lt 8 ]; then
        printf ',{"label":"disk%s","device":"%s","marker":"%s-%s","freeKiB":123456}' "$i" "$diskdev" "$token" "$i" >>expected
    fi
done
printf ']}\n' >>expected
./fixture devices >actual
cmp expected actual
# Malformed late input must not emit partial results.
printf 'bad-line-without-newline' >>mountinfo
expect 3 devices
test "$result" = '{"ok":false,"error":"unavailable"}'
cp ext4 mountinfo
rm fixed
test ! -e "$base"
test "$(cat "$marker")" = "$token"
echo 'PASS devices explicit discovery, exact JSON, trust boundaries, capacity, recheck, timeout and eight-volume limit'
"""


DIAGNOSTICS = r"""

mkdir home
echo protect >home/prefs
run 2 diag-export ../uptime
run 2 diag-export ddns-go
run 2 diag-unknown uptime
for p in uptime memcheck; do
 run 1 diag-export "$p"
 run 0 prepare "$p" 853 67108864
 run 1 diag-export "$p"
 dir="$base/$p"
 file="$dir/$p.sh"
 local="home/$p.sh"
 for v in 10 11; do
   cp "$p$v" "$local"
   (exec 9<home; flock -n 9; run 4 diag-export "$p")
   (exec 9<"$dir"; flock -n 9; run 4 diag-export "$p")
   touch lowspace
   run 1 diag-export "$p"
   rm lowspace
   touch crash
   run 3 diag-export "$p"
   rm crash
   test -z "$(ls -A "$dir")"
   touch sync_fail
   run 1 diag-export "$p"
   rm sync_fail
   test -z "$(ls -A "$dir")"
   touch remove_mount
   run 1 diag-export "$p"
   rm remove_mount
   cp ext4 mountinfo
   test -z "$(ls -A "$dir")"
   run 0 diag-export "$p"
   test "$result" = '{"ok":true,"state":"ready"}'
   test "$(ls -A "$dir")" = "$p.sh"
   cmp "$local" "$file"
   run 1 diag-export "$p"
   (exec 9<"$file"; flock -n 9; run 4 diag-remove "$p")
   run 0 diag-check "$p"
   test "$result" = '{"ok":true,"state":"verified"}'
   run 1 diag-restore "$p"
   rm "$local"
   run 0 diag-run "$p"
   if [ "$p" = uptime ]; then
      echo "$result" | grep -Eq '^\{"ok":true,"state":"done","uptimeSeconds":[0-9]{1,10}\}$'
   else
      echo "$result" | grep -Eq '^\{"ok":true,"state":"done","memory":\[[1-9][0-9]*(,[0-9]+){3}\]\}$'
   fi
   chmod 0400 "$file"
   run 1 diag-check "$p"
   chmod 0600 "$file"
   ln "$file" "$dir/link"
   run 1 diag-remove "$p"
   rm "$dir/link"
   mv "$file" "$dir/real"
   ln -s real "$file"
   run 1 diag-run "$p"
   run 1 diag-remove "$p"
   rm "$file"
   mkfifo "$file"
   run 1 diag-restore "$p"
   rm "$file"
   cp "$dir/real" "$file"
   printf X | dd of="$file" bs=1 conv=notrunc 2>/dev/null
   run 1 diag-check "$p"
   run 1 diag-run "$p"
   run 1 diag-remove "$p"
   run 1 diag-restore "$p"
   test ! -e "$local"
   mv "$dir/real" "$file"
   if [ "$v" = 11 ]; then touch noanon; fi
   touch lowspace
   run 1 diag-restore "$p"
   rm lowspace
   touch sync_fail
   # Named fallback also fails its cleanup directory sync.
   if [ "$v" = 11 ]; then run 6 diag-restore "$p"; else run 1 diag-restore "$p"; fi
   rm sync_fail
   test ! -e "$local"
   test "$(ls -A home)" = prefs
   run 0 diag-restore "$p"
   test "$result" = '{"ok":true,"state":"restored"}'
   cmp "$local" "$file"
   rm -f noanon
   run 0 diag-remove "$p"
   test "$result" = '{"ok":true,"state":"absent"}'
   test "$(cat home/prefs)" = protect
   cmp "$local" "$p$v"
   rm "$local"
 done
done
echo 'PASS diagnostic scripts, four versions, locks, interrupted publication, integrity, pipe run, internal fallback and removal'
"""


def diagnostics():
    script = SCRIPT.split('touch slow')[0].replace(
        ' -I/src test.c ', ' -DREGISTRATION_TEST -DDIAG_TEST \'-DGS_HOME="/work/home"\' -I/src test.c ')
    for plugin in ('uptime', 'memcheck'):
        for version in ('1.0', '1.1'):
            with tarfile.open(ROOT/'docs/plugins'/f'{plugin}-{version}.tar.gz', 'r:gz') as package:
                body = package.extractfile('payload' if plugin=='uptime' else 'memcheck.sh').read()
            encoded = base64.b64encode(body).decode()
            script += f'echo {encoded} | base64 -d > {plugin}{version.replace(".", "")}\n'
    return script + DIAGNOSTICS


def run(uid, diag=False):
    args = ['docker', 'create', '-i', '--pull=never', '--network=none', '--platform=linux/arm64',
            '--user', f'{uid}:{uid}', '--read-only', '--cap-drop=ALL', '--init',
            '--security-opt=no-new-privileges', '--pids-limit=48', '--memory=256m',
            '--tmpfs', f'/work:rw,exec,nosuid,nodev,size=32m,uid={uid},mode=0700',
            '--tmpfs', f'/tmp/mnt/fixture:rw,noexec,nosuid,nodev,size=128m,uid={uid},mode=0700',
            '-e', 'TMPDIR=/work', '-v', f'{ROOT}/tools/volume_probe.c:/volume_probe.c:ro']
    if diag:
        # Only the diagnostic worker needs to switch to unprivileged users.
        args.extend(['--cap-add=SETUID', '--cap-add=SETGID'])
    elif uid==0:
        for i in range(1,9):
            size=208 if i==1 else 1
            args.extend(['--tmpfs', f'/tmp/mnt/disk{i}:rw,noexec,nosuid,nodev,size={size}m,mode=0700'])
    for header in ('volume_cli.h', 'volume_devices.h', 'volume_swap.h', 'volume_stats.h','volume_ddns.h','ddns_files.h','ddns_spec.h','child_fds.h',
                   'volume_diag.h','memrun.h','package.h'):
        args.extend(['-v', f'{ROOT}/src/{header}:/src/{header}:ro'])
    args.extend(['gs7-dev:arm64', 'sh', '-s'])
    cid = subprocess.check_output(args, text=True, timeout=180).strip()
    try:
        script=SCRIPT.replace('dir=$base/gs7-swap',DEVICES+'dir=$base/gs7-swap')
        script=script.replace(' -I/src test.c ', ' -DREGISTRATION_TEST -I/src test.c ')
        if diag:
            script=diagnostics()
        subprocess.run(['docker', 'start', '-ai', cid], input=script, text=True, check=True, timeout=60)
    finally:
        subprocess.run(['docker', 'rm', '-f', cid], check=True, timeout=180, stdout=subprocess.DEVNULL)


if __name__ == '__main__':
    for identity in (65534, 0):
        run(identity)
    run(0, diag=True)
