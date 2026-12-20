"""Run only the pinned upstream client in an isolated network with dummy data."""
from pathlib import Path
import subprocess
import ddns_runtime

ROOT = Path(__file__).resolve().parents[1]
PROBE = r"""
set -eu
umask 077
cd /tmp
test "$(awk -F: 'NR>2{gsub(/ /,"",$1); print $1}' /proc/net/dev)" = lo
cc -Wall -Wextra -Werror -std=c11 -Os -I/src '-DGS_HOME="/tmp/test-center"' /installer.c -lcrypto -o ctl
cat > payload
# Simulate space disappearing after the temporary configuration is synced.
cat > low.c <<'C'
#define _GNU_SOURCE
#include <sys/statvfs.h>
static int limited(int fd, struct statvfs *fs) {
    static unsigned calls;
    if(fstatvfs(fd,fs))return -1;
    if(++calls==2)fs->f_bavail=0;
    return 0;
}
#define fstatvfs(fd,fs) limited(fd,fs)
#include "/installer.c"
C
cc -Wall -Wextra -Werror -std=c11 -Os -I/src '-DGS_HOME="/tmp/test-center"' low.c -lcrypto -o low
cat > web.c <<'C'
#define GS_HOME "/tmp/test-center"
#define GS_DDNS_CTL "/tmp/ctl"
static int https;
#define GS_DDNS_WEB https
#include "center_api.h"
int main(int argc,char **argv){
    (void)argv;
    https=argc==1;
    char buf[1024]={0};
    size_t n=fread(buf,1,sizeof(buf),stdin);
    FILE *f=fmemopen(buf,n,"r");
    if(!f)return 2;
    gs_input(NULL,f,n,NULL);
    fclose(f);
    gs_output(NULL,stdout);
    for(size_t i=0;i<sizeof(gs_op);i++)if(gs_op[i])return 3;
    return n==sizeof(buf);
}
C
cc -Wall -Werror -Os -I/src web.c -lcrypto -o web
dir=/tmp/test-center/ddns-go
conf=$dir/service.json
expect(){
    want=$1;shift
    out=$(./ctl "$@") || { echo "$out";exit 1; }
    test "$out" = "{\"ok\":true,\"state\":\"$want\",\"dnsVerified\":false}" || exit 1
}
reject(){
    want=$1;shift
    if out=$(./ctl "$@"); then exit 1;fi
    test "$out" = "{\"ok\":false,\"error\":\"$want\"}" || { echo "$out";exit 1; }
}
settings(){
    wanted="{\"ok\":true,\"state\":\"stopped\",\"dnsVerified\":false,\"settings\":\"$1\"}"
    test "$(timeout 2 ./ctl status)" = "$wanted"
    test "$(printf ddns:status | timeout 2 ./web)" = "$wanted"
}
settings missing
expect stopped stop
printf ddns:status | ./web http | grep -q '"ok":false'
expect cleared clear
reject absent start
reject invalid_config configure </dev/null
test ! -e test-center
cat > good <<'JSON'
{"dnsconf":[{"ipv4":{"enable":true,"gettype":"url","url":"https://api.ipify.org","domains":["example.invalid"]},"ipv6":{"enable":false},"dns":{"name":"cloudflare","secret":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}}],"notallowwanaccess":true}
JSON
cat > pod <<'JSON'
{"dnsconf":[{"ipv4":{"enable":true,"gettype":"url","url":"https://api.ipify.org","domains":["example.invalid"]},"ipv6":{"enable":false},"dns":{"name":"dnspod","id":"123","secret":"BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"}}],"notallowwanaccess":true}
JSON
{ echo ddns:configure;cat pod; } > request
./web http <request | grep -q '"ok":false'
test ! -e test-center
./web <request | grep -q '"state":"configured"'
cmp pod "$conf"
touch -a -t 200001010000 "$conf"
access=$(stat -c '%X' "$conf")
settings ready
test "$(stat -c '%X' "$conf")" = "$access"
(
    exec 9<"$dir"
    flock -n 9
    if out=$(timeout 2 ./ctl status); then exit 1; fi
    test "$out" = '{"ok":false,"error":"busy"}'
    printf ddns:status | timeout 2 ./web | grep -q ddns_rejected
    flock -u 9
)
test "$(stat -c '%u:%a' "$dir")" = 0:700
test "$(ls -A "$dir")" = service.json
reject missing_or_unsafe start
if out=$(./low configure <good); then exit 1;fi
test "$out" = '{"ok":false,"error":"space"}'
test ! -e "$dir/.service.stage"
for target in client .client.stage; do
    ln -s /dev/null "$dir/$target"
    reject missing_or_unsafe configure <good
    rm "$dir/$target"
done
echo broken > "$dir/client"
chmod 500 "$dir/client"
reject missing_or_unsafe configure <good
rm "$dir/client"
chmod 755 "$dir"
settings invalid
reject unsafe_directory configure <good
chmod 700 "$dir"
ln -s /dev/null "$dir/.service.stage"
reject unsafe_config configure <good
rm "$dir/.service.stage"
ln "$conf" duplicate
settings invalid
reject unsafe_config configure <good
rm duplicate
cmp pod "$conf"
echo "PASS HTTPS config before install, directory safety, low-space rollback and no client fallback"
sed 's/"123"/"0123"/' pod > bad
reject invalid_config configure <bad
printf ddns:clear | ./web | grep -q '"state":"cleared"'
test ! -e "$conf"
settings missing
mkfifo "$conf"
settings invalid
rm "$conf"
ln -s /tmp/pod "$conf"
settings invalid
rm "$conf"
head -c 768 /dev/zero > "$conf"
settings invalid
rm "$conf"
expect configured configure <good
settings ready
cmp good "$conf"
./ctl install <payload
cmp good "$conf"
test "$(stat -c '%u:%a' "$conf")" = 0:600
for pattern in 's/cloudflare/callback/' 's/example.invalid/-bad.invalid/' 's/https:/http:/' 's/AAA/@@@/' 's/}$/,"extra":1}/';do
    sed "$pattern" good > bad
    reject invalid_config configure <bad
    cmp good "$conf"
done
chmod 644 "$conf";settings invalid;reject missing_or_unsafe start;chmod 600 "$conf"
echo broken > "$conf";settings invalid;reject invalid_config start
expect configured configure <good
expect running start
reject busy start
reject busy configure <good
reject busy clear
reject busy remove
printf ddns:remove | ./web | grep -q ddns_rejected
check(){
    ./ctl status | grep -q '^{"ok":true,"state":"running","dnsVerified":false,"activity":[01],"lastSuccess":0}$'
    awk '$4=="0A"{exit 1}' /proc/net/tcp /proc/net/tcp6
    pid=$(awk '$1=="Uid:"&&$2==48731 {split(FILENAME,p,"/");print p[3]}' /proc/[0-9]*/status)
    test -n "$pid"
    grep -q '^NoNewPrivs:.*1' "/proc/$pid/status"
    grep -q '^CapEff:.*0000000000000000' "/proc/$pid/status"
    ! grep -a -q 'AAAAA' "/proc/$pid/cmdline"
}
check
first=$pid
kill -TERM "$first"
sleep 1.5
check
test "$first" != "$pid"
expect stopped stop
expect cleared clear
expect configured configure <good
test ! -e "/proc/$pid"
settings ready
expect stopped stop
printf ddns:start | ./web | grep -q '"state":"queued"'
sleep 1
printf ddns:status | ./web | grep -q '"state":"running"'
printf ddns:stop | ./web | grep -q '"state":"queued"'
sleep 1
settings ready
expect cleared clear
test ! -e "$conf"
settings missing
./ctl remove
settings missing
echo "PASS CLI and HTTPS settings summary, no secret output, lock, FIFO and link refusal, no atime updates"
echo "PASS config rejection, UID isolation, no listener, singleton, restart, stop and clear"
"""

if __name__ == '__main__':
    cache = ROOT/'out/ddns-eval'
    raw = ddns_runtime.executable(cache/ddns_runtime.ARCHIVE, cache/'checksums.txt')
    cmd = ['docker','create','-i','--init','--pull=never','--platform=linux/arm64',
           '--network=none','--read-only','--cap-drop=ALL','--cap-add=CHOWN',
           '--cap-add=SETUID','--cap-add=SETGID','--cap-add=KILL','--cap-add=FOWNER',
           '--security-opt=no-new-privileges','--pids-limit=64','--memory=192m',
           '--tmpfs=/tmp:rw,exec,nosuid,nodev,size=80m,mode=1777',
           '-v',str(ROOT/'tools/ddns_install.c')+':/installer.c:ro',
           '-v',str(ROOT/'src')+':/src:ro','gs7-dev:arm64','sh','-ec',PROBE]
    cid=subprocess.check_output(cmd,text=True,timeout=120).strip()
    try:
        subprocess.run(['docker','start','-ai',cid],input=raw,check=True,timeout=60)
    finally:
        subprocess.run(['docker','rm','-f',cid],check=True,stdout=subprocess.DEVNULL)
