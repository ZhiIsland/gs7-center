"""Internal P4-05 CLI test with the two pinned ARM64 releases in isolated tmpfs.
Interruptions kill the installer process, not the filesystem or power supply.
"""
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
dd iflag=fullblock bs=10879138 count=1 of=old status=none
cat > new
echo "$1  old" | sha256sum -c -
echo "$2  new" | sha256sum -c -
cc_build() {
    cc -Wall -Wextra -Werror -std=c11 -Os -I/src '-DGS_HOME="/tmp/test-center"' "$@" -lcrypto
}
cc_build /installer.c -o ctl
cc_build -DGS_DDNS_RESERVE_KIB=1048576 /installer.c -o limited
# Faults only in this binary. Simulate a killed writer, missing exchange
# support, and loss of the reply on both sides of the atomic switch.
cat > fault.c <<'C'
#define _GNU_SOURCE
#include <stdlib.h>
#include <stdio.h>
#include <unistd.h>
#include <errno.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/syscall.h>
static int inject(const char *s){return !strcmp(getenv("FAULT"),s);}
static ssize_t partial(int fd,const void *buf,size_t count){
    if(inject("partial")){
        if(write(fd,buf,count/2)<0)abort();
        _exit(88);
    }
    return write(fd,buf,count);
}
static int sync_test(int fd){
    static int directories;
    struct stat st;
    if(fstat(fd,&st))return -1;
    if(S_ISDIR(st.st_mode)&&!fstatat(fd,".client.previous",&st,0)){
        directories++;
        if((directories==1&&inject("before"))||(directories==2&&inject("after"))) _exit(88);
    }
    return fsync(fd);
}
static int rename_test(int from,const char *a,int to,const char *b){
    int rc=renameat(from,a,to,b);
    if(!rc&&inject("rollback"))_exit(88);
    return rc;
}
#define write partial
#define fsync sync_test
#define renameat rename_test
#include "/installer.c"
C
cc_build fault.c -o fault
printf '#include <sys/syscall.h>\n#undef SYS_renameat2\n#include "/installer.c"\n' > noexchange.c
cc_build -D_GNU_SOURCE= noexchange.c -o noexchange
cat > sealed.c <<'C'
#define _GNU_SOURCE
#include <fcntl.h>
#include <unistd.h>
#include <sys/mman.h>
#include <assert.h>
int main(void){
    int fd=memfd_create("usb",MFD_ALLOW_SEALING);
    char block[16384];
    ssize_t n;
    while((n=read(0,block,sizeof(block)))>0)assert(write(fd,block,n)==n);
    assert(!n&&lseek(fd,0,SEEK_SET)==0);
    assert(!fcntl(fd,F_ADD_SEALS,F_SEAL_WRITE|F_SEAL_GROW|F_SEAL_SHRINK|F_SEAL_SEAL));
    assert(dup2(fd,0)==0);
    execl("./ctl","ctl","start-sealed",NULL);
    return 2;
}
C
cc_build sealed.c -o sealed
dir=/tmp/test-center/ddns-go
app=$dir/client
backup=$dir/.client.previous
cfg=$dir/service.json
cat > good <<'JSON'
{"dnsconf":[{"ipv4":{"enable":true,"gettype":"url","url":"https://api.ipify.org","domains":["example.invalid"]},"ipv6":{"enable":false},"dns":{"name":"dnspod","id":"123","secret":"BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"}}],"notallowwanaccess":true}
JSON
expect(){
    code=$1
    wanted=$2
    shift 2
    rc=0
    result=$("$@") || rc=$?
    if test "$rc" != "$code" || test "$result" != "$wanted"; then
        echo "unexpected response for $* (expected code $code, got $rc)" >&2
        exit 1
    fi
}
reject(){ reason=$1; shift; expect 1 "{\"ok\":false,\"error\":\"$reason\"}" "$@"; }
version(){ expect "$1" "{\"ok\":true,\"version\":\"$2\",\"rollback\":$3}" ./ctl version; }
changed(){ expect 0 '{"ok":true,"state":"installed","changed":true}' ./ctl "$1"; }
check(){
    cmp "$1" "$app"
    cmp good "$cfg"
    test "$(stat -c '%u:%a:%i' "$cfg")" = "0:600:$inode"
    test "$(stat -c '%u:%a:%h' "$app")" = 0:500:1
    ./ctl verify | grep -q '"state":"verified"'
}
version 3 absent false
reject absent ./ctl upgrade < new
reject absent ./ctl rollback
reject invalid_payload ./ctl install < new
reject invalid_payload ./ctl restore < new
changed install < old
./ctl configure < good | grep -q configured
inode=$(stat -c '%i' "$cfg")
version 0 6.18.2 false
reject invalid_payload ./sealed < new
reject invalid_payload ./ctl upgrade < old
reject invalid_payload ./ctl upgrade </dev/null
(cat new; printf x) | reject invalid_payload ./ctl upgrade
reject wrong_version ./ctl rollback
reject space ./limited upgrade < new
test ! -e "$backup"
./ctl start | grep -q running
reject busy ./ctl upgrade < new
./ctl stop | grep -q stopped
./ctl auto-enable | grep -q true
ln -s client "$backup"
reject unsafe_file ./ctl upgrade < new
test -L "$backup"
rm "$backup"
for mode in 600 500; do
    printf unrelated > "$backup"
    chmod "$mode" "$backup"
    rc=0
    ./ctl upgrade < new >/dev/null || rc=$?
    test "$rc" = 1
    reject unsafe_file ./ctl remove
    test "$(cat "$backup")" = unrelated
    rm "$backup"
done
FAULT=partial expect 88 '' ./fault upgrade < new
test -s "$dir/.client.stage"
test ! -e "$backup"
check old
version 0 6.18.2 false
./ctl auto-status | grep -q true
reject exchange ./noexchange upgrade < new
check old
test ! -e "$backup"
echo 'PASS upgrade boundaries, sealed USB restrictions, reserve, lock, interrupted stage and unsupported exchange'
./ctl auto-enable | grep -q true
FAULT=before expect 88 '' ./fault upgrade < new
check old
cmp new "$backup"
./ctl auto-status | grep -q false
version 0 6.18.2 false
FAULT=after expect 88 '' ./fault upgrade < new
check new
cmp old "$backup"
version 6 6.18.3 true
reject wrong_version ./ctl upgrade < new
reject wrong_version ./ctl install < old
reject exists ./ctl restore < old
reject space ./limited rollback
cmp old "$backup"
./ctl auto-enable | grep -q true
./ctl start | grep -q running
reject busy ./ctl rollback
version 6 6.18.3 true
./ctl stop | grep -q stopped
FAULT=rollback expect 88 '' ./fault rollback
check old
test ! -e "$backup"
./ctl auto-status | grep -q false
version 0 6.18.2 false
echo 'PASS interrupted upgrade and rollback, no implicit downgrade, both services start, settings intact and consent revoked'
changed upgrade < new
chmod 600 "$backup"
printf X | dd of="$backup" bs=1 seek=10879137 conv=notrunc 2>/dev/null
chmod 500 "$backup"
version 7 6.18.3 false
reject no_rollback ./ctl rollback
reject unsafe_file ./ctl remove
check new
rm "$backup"
version 7 6.18.3 false
reject no_rollback ./ctl rollback
reject wrong_version ./ctl install < old
ln -s client "$backup"
reject version_unavailable ./ctl version
reject no_rollback ./ctl rollback
test -L "$backup"
rm "$backup"
cp old "$backup"
chmod 500 "$backup"
version 6 6.18.3 true
changed rollback
check old
test ! -e "$backup"
changed upgrade < new
./ctl remove | grep -q absent
version 3 absent false
test ! -e "$backup"
cmp good "$cfg"
echo 'PASS corrupted, missing and linked backups refused, verified rollback and uninstall cleanup'
"""


if __name__ == '__main__':
    old = ROOT / 'out/ddns-eval'
    new = ROOT / 'out/ddns-next'
    payload = ddns_runtime.executable(old / ddns_runtime.ARCHIVE, old / 'checksums.txt')
    payload += ddns_runtime.executable(new / ddns_runtime.NEXT_ARCHIVE, new / 'checksums.txt', upgrade=True)
    args = ['docker', 'create', '-i', '--init', '--pull=never', '--platform=linux/arm64',
            '--network=none', '--read-only', '--cap-drop=ALL', '--cap-add=CHOWN',
            '--cap-add=SETUID', '--cap-add=SETGID', '--cap-add=KILL', '--cap-add=FOWNER',
            '--security-opt=no-new-privileges', '--pids-limit=64', '--memory=192m',
            '--tmpfs=/tmp:rw,exec,nosuid,nodev,size=96m,mode=1777',
            '-v', str(ROOT / 'tools/ddns_install.c') + ':/installer.c:ro',
            '-v', str(ROOT / 'src') + ':/src:ro',
            'gs7-dev:arm64', 'sh', '-ec', PROBE, 'probe',
            ddns_runtime.BINARY_SHA, ddns_runtime.NEXT_BINARY_SHA]
    cid = subprocess.check_output(args, text=True, timeout=45).strip()
    try:
        subprocess.run(['docker', 'start', '-ai', cid], input=payload, check=True, timeout=90)
    finally:
        subprocess.run(['docker', 'rm', '-f', cid], check=True, stdout=subprocess.DEVNULL, timeout=20)
