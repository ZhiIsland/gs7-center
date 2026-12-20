"""Opt-in DDNS boot policy. ARM64 only, no external network, synthetic settings."""
from pathlib import Path
import subprocess
import ddns_runtime

ROOT = Path(__file__).resolve().parents[1]
PROBE = r"""
set -eu
umask 077
cd /tmp
test "$(uname -m)" = aarch64
test "$(awk -F: 'NR>2{gsub(/ /,"",$1); print $1}' /proc/net/dev)" = lo
cat > payload
cc -Wall -Wextra -Werror -std=c11 -Os -I/src '-DGS_HOME="/tmp/test-center"' /installer.c -lcrypto -o ctl
cat > web.c <<'C'
#define GS_HOME "/tmp/test-center"
#define GS_DDNS_CTL "/tmp/ctl"
static int https;
#define GS_DDNS_WEB https
#include "center_api.h"
int main(int argc,char **argv){
    (void)argv;
    https=argc==1;
    char body[512];
    size_t n=fread(body,1,sizeof(body),stdin);
    if(!n||n>=sizeof(body))return 2;
    FILE *input=fmemopen(body,n,"r");
    if(!input)return 2;
    gs_input(NULL,input,n,NULL);
    fclose(input);
    gs_output(NULL,stdout);
    return 0;
}
C
cc -Wall -Werror -Os -I/src web.c -lcrypto -o web
cat > good <<'JSON'
{"dnsconf":[{"ipv4":{"enable":true,"gettype":"url","url":"https://api.ipify.org","domains":["example.invalid"]},"ipv6":{"enable":false},"dns":{"name":"dnspod","id":"123","secret":"BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"}}],"notallowwanaccess":true}
JSON
cat > boot.c <<'C'
#define _GNU_SOURCE
#include <stdlib.h>
#define GS_HOME "/tmp/test-center"
#define GS_DDNS_CTL "/tmp/ctl"
#include <assert.h>
#include <fcntl.h>
#include <stdint.h>
#include <string.h>
#include <sys/wait.h>
#include <time.h>
static int seconds,network,synced;
static int simulated_time(clockid_t id,struct timespec *out){
    assert(id==CLOCK_BOOTTIME);
    out->tv_sec=seconds;
    out->tv_nsec=0;
    return 0;
}
static int nvram_match(const char *key,const char *value){
    if(!strcmp(key,"ntp_ready")&&!strcmp(value,"1"))return synced;
    if(!strcmp(key,"link_internet")&&!strcmp(value,"2"))return network;
    abort();
}
#define clock_gettime simulated_time
#include "boot_check.h"
static void no_child(void){
    gs_boot_try();
    assert(waitpid(-1,NULL,WNOHANG)<0&&errno==ECHILD);
}
int main(int argc,char **argv){
    int status;
    (void)argv;
    network=synced=1;
    seconds=59;no_child();
    seconds=60;synced=0;no_child();
    network=0;synced=1;no_child();
    network=1;
    if(argc==1){no_child();return 0;}
    gs_boot_try();
    assert(waitpid(-1,&status,0)>0&&WIFEXITED(status));
    assert(WEXITSTATUS(status)==(argc==2?0:1));
    no_child();
    return 0;
}
C
cc -Wall -Wextra -Werror -Os -I/src boot.c -o heartbeat
dir=/tmp/test-center/ddns-go
marker=$dir/autostart
latch=/tmp/.gs7-ddns-boot/handled
web(){
    reply=$(printf '%s' "ddns:$1" | timeout 3 ./web)
    test "$reply" = "{\"ok\":true,\"autoEnabled\":$2}"
}
reject(){
    if timeout 6 ./ctl "$1" >result; then echo "unexpected success: $1"; exit 1; fi
    grep -q '"ok":false' result
}
bad_web(){
    printf '%s' "ddns:$1" | timeout 3 ./web | grep -q '"ok":false'
}
# Simulate reboot solely by clearing the private volatile latch, in the container.
boot(){
    rm -f "$latch"
}
web auto-status false
./heartbeat
web auto-disable false
bad_web auto-enable
reject auto-boot
test ! -e test-center
for op in auto-enable auto-disable auto-status; do
    printf '%s' "ddns:$op" | ./web http | grep -q '"ok":false'
done
for op in auto-boot 'auto-enable ' 'auto-enable;start' 'auto-disable /tmp/x' 'auto-status extra' AUTO-ENABLE; do
    bad_web "$op"
done
printf 'ddns:auto-enable\000x' | ./web | grep -q '"ok":false'
./ctl configure <good >/dev/null
bad_web auto-enable
test ! -e "$marker"
./ctl clear >/dev/null
./ctl install <payload >/dev/null
bad_web auto-enable
./ctl configure <good >/dev/null
echo malformed > "$dir/service.json"
bad_web auto-enable
./ctl configure <good >/dev/null
chmod 700 "$dir/client"
printf X | dd of="$dir/client" conv=notrunc bs=1 count=1 2>/dev/null
chmod 500 "$dir/client"
bad_web auto-enable
./ctl install <payload >/dev/null
(
    exec 9<"$dir"
    flock -n 9
    bad_web auto-enable
    flock -u 9
)
test ! -e "$marker"
web auto-enable true
web auto-status true
test "$(stat -c '%u:%a' "$marker")" = 0:600
! grep -q 'BBBB\|example.invalid' "$marker"
inode=$(stat -c '%i' "$marker")
web auto-enable true
test "$inode" = "$(stat -c '%i' "$marker")"
reject auto-boot
test -e "$latch"
./ctl status | grep -q '"state":"stopped"'
boot
./ctl stop >/dev/null
reject auto-boot
web auto-status true
echo 'PASS default off, HTTPS allowlist, no USB fallback, bad configuration, hash, lock, consent and stop latch'
boot
timeout 6 ./heartbeat launch
./ctl status | grep -q '"state":"running","dnsVerified":false,"startSource":"auto","retries":0,'
./ctl stop >/dev/null
timeout 6 ./heartbeat skipped retry
./ctl status | grep -q '"state":"stopped"'
echo 'PASS HTTPS heartbeat checks one boot minute, NTP, internet and a process restart after stop'
boot
# Once the helper has consumed its one shot, its control listener is bound.
# A stop during launch must reach it even before the child reports ready.
timeout 6 ./ctl auto-boot >first &
launcher=$!
for n in $(seq 1 100); do
    test ! -f "$latch" || break
    sleep .01
done
test -f "$latch"
timeout 6 ./ctl stop | grep -q '"state":"stopped"'
wait "$launcher"
reject auto-boot
./ctl status | grep -q '"state":"stopped"'
echo 'PASS manual stop while auto-start is in progress'
boot
# Only one competing boot worker may create a live instance.
for n in 1 2 3 4; do
    (timeout 6 ./ctl auto-boot >"launch$n" || :) &
done
wait
test "$(grep -l '"state":"running"' launch* | wc -l)" -eq 1
./ctl status | grep -q '"state":"running","dnsVerified":false,"startSource":"auto","retries":0,'
test -e "$latch"
web auto-status true
./ctl stop | grep -q '"state":"stopped"'
reject auto-boot
./ctl start | grep -q '"state":"running"'
web auto-disable false
./ctl status | grep -q '"state":"running","dnsVerified":false,"startSource":"manual","retries":0,'
./ctl stop >/dev/null
test ! -e "$marker"
boot
reject auto-boot
web auto-enable true
./ctl configure <good >/dev/null
web auto-status false
test ! -e "$marker"
web auto-enable true
./ctl clear >/dev/null
test ! -e "$marker"
./ctl configure <good >/dev/null
web auto-enable true
./ctl remove >/dev/null
test ! -e "$marker"
cmp good "$dir/service.json"
./ctl install <payload >/dev/null
web auto-status false
echo 'PASS concurrent boot singleton, manual restart, disable without stopping, reset and removal revoke consent'
web auto-enable true
boot
chmod 700 "$dir/client"
printf X | dd of="$dir/client" conv=notrunc bs=1 count=1 2>/dev/null
chmod 500 "$dir/client"
web auto-status false
reject auto-boot
./ctl install <payload >/dev/null
test ! -e "$marker"
web auto-enable true
boot
rm "$marker"
ln -s "$dir/service.json" "$marker"
reject auto-boot
bad_web auto-enable
web auto-disable false
cmp good "$dir/service.json"
web auto-enable true
boot
chmod 755 /tmp/.gs7-ddns-boot
reject auto-boot
chmod 700 /tmp/.gs7-ddns-boot
./ctl stop >/dev/null
web auto-disable false
./ctl clear >/dev/null
./ctl remove >/dev/null
test -z "$(ls -A "$dir")"
echo 'PASS stale identity, symlink refusal, private boot directory, clean shutdown'
"""

if __name__ == '__main__':
    cache = ROOT / 'out/ddns-eval'
    raw = ddns_runtime.executable(cache / ddns_runtime.ARCHIVE, cache / 'checksums.txt')
    cmd = ['docker', 'create', '-i', '--init', '--pull=never', '--platform=linux/arm64',
           '--network=none', '--read-only', '--cap-drop=ALL', '--cap-add=CHOWN',
           '--cap-add=SETUID', '--cap-add=SETGID', '--cap-add=KILL', '--cap-add=FOWNER',
           '--security-opt=no-new-privileges', '--pids-limit=64', '--memory=192m',
           '--tmpfs=/tmp:rw,exec,nosuid,nodev,size=80m,mode=1777',
           '-v', str(ROOT/'tools/ddns_install.c')+':/installer.c:ro',
           '-v', str(ROOT/'src')+':/src:ro', 'gs7-dev:arm64', 'sh', '-ec', PROBE]
    container = subprocess.check_output(cmd, text=True, timeout=30).strip()
    try:
        subprocess.run(['docker', 'start', '-ai', container], input=raw, check=True, timeout=60)
    finally:
        subprocess.run(['docker', 'rm', '-f', container], check=True, stdout=subprocess.DEVNULL)
