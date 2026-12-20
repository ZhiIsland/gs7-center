"""Exercise the real volume and DDNS executables on isolated tmpfs.
Mock only the external USB identity and mount records, never a real volume.
"""
import subprocess
from ddns_runtime import ARCHIVE, executable
from volume_cli import SCRIPT, ROOT

SETUP = SCRIPT.split('dir=$base/gs7-swap')[0].replace(
    'test.c -lcrypto', ''''-DGS_HOME="/work/home"' '-DGS_DDNS_CTL="/work/ctl"' test.c -lcrypto''')
SETUP = SETUP.replace('#define fstatvfs mock_stat', r"""
static int pool_sync(int fd) {
    if (flag("interrupt")) _exit(3);
    if (flag("ioerror")) {errno=EIO; return -1;}
    if (flag("late_loss")) unlink("mountinfo");
    if (flag("late_swap")) {
        FILE *f=fopen("/tmp/mnt/fixture/.gs7-volume-id","w");
        if (!f || fputs("synthetic-replacement-0000\n",f)<0 || fclose(f)) abort();
    }
    if (flag("racing_client")) {
        FILE *f=fopen("/tmp/mnt/fixture/gs7-plugins/ddns-go/client","wx");
        if (!f || fputs("do not overwrite",f)<0 || fclose(f)) abort();
    }
    return fsync(fd);
}
#define fsync pool_sync
#define fstatvfs mock_stat""")
POOL = r"""
cc -Wall -Wextra -Werror -std=c11 -Os -I/src '-DGS_HOME="/work/home"' /installer.c -lcrypto -o ctl
cat > raw
external=$base/ddns-go
test ! -e /work/home
run 2 ddns-import other <raw
run 1 ddns-import ddns-go <raw
run 0 prepare ddns-go 10879138 67108864
expect 2 ddns-import ../fixture "$dev" "$token" ddns-go <raw
expect 1 ddns-import fixture "$dev" wrong-volume-00000 ddns-go <raw
expect 1 ddns-import fixture 8:999999 "$token" ddns-go <raw
run 1 ddns-import ddns-go </dev/null
head -c 10879137 raw >bad
run 1 ddns-import ddns-go <bad
cat raw >bad
printf x >>bad
run 1 ddns-import ddns-go <bad
cat raw >bad
printf X | dd of=bad conv=notrunc 2>/dev/null
run 1 ddns-import ddns-go <bad
rm bad
for fault in internal readonly drop interrupt ioerror late_loss; do
    touch "$fault"
    if [ "$fault" = interrupt ]; then run 3 ddns-import ddns-go <raw
    else run 1 ddns-import ddns-go <raw; fi
    rm "$fault"
    cp ext4 mountinfo
    test -z "$(ls -A "$external")"
    test ! -e /work/home
done
touch late_swap
run 1 ddns-import ddns-go <raw
rm late_swap
test -z "$(ls -A "$external")"
printf '%s\n' "$token" >"$marker"
touch racing_client
run 1 ddns-import ddns-go <raw
rm racing_client
test "$(cat "$external/client")" = 'do not overwrite'
rm "$external/client"
ln -s /work/raw "$external/client"
run 1 ddns-import ddns-go <raw
test -L "$external/client"
rm "$external/client"
(
    exec 9<"$mnt"; flock -n 9
    run 4 ddns-import ddns-go <raw
)
cat raw | expect 0 ddns-import fixture "$dev" "$token" ddns-go
test "$(ls -A "$external")" = client
test "$(stat -c '%u:%a:%s:%h' "$external/client")" = 0:500:10879138:1
inode=$(stat -c %i "$external/client")
run 1 ddns-import ddns-go <raw
test "$(stat -c %i "$external/client")" = "$inode"
cmp raw "$external/client"
run 0 ddns-check ddns-go
test ! -e /work/home
run 0 ddns-remove ddns-go
run 0 remove-empty ddns-go
echo 'PASS offline USB import from stdin, exact length and SHA-256, no JFFS writes, no overwrites, interrupted copy and stale mount'
./ctl install <raw
./ctl configure <<'CONFIG'
{"dnsconf":[{"ipv4":{"enable":true,"gettype":"url","url":"https://api.ipify.org","domains":["example.invalid"]},"ipv6":{"enable":false},"dns":{"name":"cloudflare","secret":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}}],"notallowwanaccess":true}
CONFIG
home=/work/home/ddns-go
external=$base/ddns-go
conf=$(sha256sum "$home/service.json")
run 0 prepare ddns-go 10879138 67108864
(
    exec 9<"$home"; flock -s -n 9
    run 4 ddns-import ddns-go <raw
)
test -z "$(ls -A "$external")"
run 0 ddns-import ddns-go <raw
test "$result" = '{"ok":true,"state":"ready"}'
cmp raw "$external/client"
cmp raw "$home/client"
test "$(sha256sum "$home/service.json")" = "$conf"
run 0 ddns-remove ddns-go
run 0 remove-empty ddns-go
run 2 ddns-export other
run 1 ddns-export ddns-go
run 0 prepare ddns-go 10879138 67108864
touch drop
run 1 ddns-export ddns-go
rm drop
cp ext4 mountinfo
test -z "$(ls -A "$external")"
for fault in interrupt ioerror late_loss; do
    touch "$fault"
    if [ "$fault" = interrupt ]; then run 3 ddns-export ddns-go
    else run 1 ddns-export ddns-go; fi
    rm "$fault"
    cp ext4 mountinfo
    test -z "$(ls -A "$external")"
    ./ctl verify
done
ln -s "$home/client" "$external/client"
run 1 ddns-export ddns-go
run 1 ddns-remove ddns-go
rm "$external/client"
run 0 ddns-export ddns-go
run 1 ddns-export ddns-go
run 1 ddns-restore ddns-go
test "$(ls -A "$external")" = client
cmp "$external/client" raw
run 0 ddns-check ddns-go
./ctl remove
test ! -e "$home/client"
if ./ctl start-sealed <raw; then exit 1; fi
echo 'MemAvailable: 1024 kB' >meminfo
run 8 ddns-start ddns-go
echo 'MemAvailable: 1048576 kB' >meminfo
chmod 600 "$external/client"
printf X | dd of="$external/client" conv=notrunc 2>/dev/null
chmod 500 "$external/client"
for op in ddns-check ddns-start ddns-remove ddns-restore; do run 1 "$op" ddns-go; done
test ! -e "$home/client"
chmod 600 "$external/client"
cat raw > "$external/client"
chmod 500 "$external/client"
run 0 ddns-start ddns-go
./ctl status | grep '"state":"running"'
run 4 ddns-remove ddns-go
run 1 ddns-start ddns-go
run 1 ddns-restore ddns-go
mv "$external" "$external.offline"
./ctl stop
run 1 ddns-start ddns-go
test ! -e "$home/client"
mv "$external.offline" "$external"
run 0 ddns-restore ddns-go
./ctl verify
run 0 ddns-remove ddns-go
test "$(sha256sum "$home/service.json")" = "$conf"
test -z "$(ls -A "$external")"
run 0 remove-empty ddns-go
echo 'PASS P6-08 verified USB-only start, no credentials on disk, source preserved, recovery and cleanup'
"""

if __name__ == '__main__':
    cache = ROOT / 'out/ddns-eval'
    raw = executable(cache / ARCHIVE, cache / 'checksums.txt')
    cmd = ['docker', 'run', '-i', '--rm', '--pull=never', '--network=none',
           '--platform=linux/arm64', '--init', '--read-only', '--cap-drop=ALL',
           '--cap-add=CHOWN', '--cap-add=SETUID', '--cap-add=SETGID',
           '--cap-add=FOWNER', '--cap-add=KILL', '--security-opt=no-new-privileges',
           '--pids-limit=48', '--memory=256m', '--tmpfs=/work:exec,nosuid,nodev,size=64m,mode=0700',
           '--tmpfs=/tmp/mnt/fixture:noexec,nosuid,nodev,size=128m,mode=0700',
           '-v', f'{ROOT}/src:/src:ro', '-v', f'{ROOT}/tools/volume_probe.c:/volume_probe.c:ro',
           '-v', f'{ROOT}/tools/ddns_install.c:/installer.c:ro',
           '-e', 'TMPDIR=/work', 'gs7-dev:arm64','sh','-ec',SETUP+POOL]
    subprocess.run(cmd,input=raw,timeout=240,check=True)
