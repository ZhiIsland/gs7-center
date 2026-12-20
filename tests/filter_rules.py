"""Real HTTPS POST decoder and filter store in an offline ARM64 tmpfs."""
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
SOURCE = r'''
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <unistd.h>
#include <sys/statvfs.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static int https=1;
static const char *fault="";
static int inject_rename(int from,const char *a,int to,const char *b){
    if(!strcmp(fault,"before"))_exit(88);
    if(!strcmp(fault,"ro")){errno=EROFS;return -1;}
    int rc=renameat(from,a,to,b);
    if(!rc&&!strcmp(fault,"after"))_exit(88);
    return rc;
}
static int inject_space(int fd,struct statvfs *fs){
    int rc=fstatvfs(fd,fs);
    if(!rc&&!strcmp(fault,"low"))fs->f_bavail=1;
    return rc;
}
#define renameat inject_rename
#define fstatvfs inject_space
#define GS_HOME "/tmp/home"
#define GS_DDNS_WEB https
#define GS_SMART_CTL "/bin/false"
#define GS_TRIAL_CTL "/bin/false"
#include "center_api.h"
int main(int argc,char **argv){
    umask(077);
    if(argc==2)fault=argv[1];
    if(!strcmp(fault,"http"))https=0;
    if(!strcmp(fault,"hold")||!strcmp(fault,"missing")){
        struct gs_filter_snapshot s;
        int lock=gs_filter_acquire(&s);
        if(!strcmp(fault,"missing"))return lock>=0||errno!=ENOENT;
        if(lock<0||s.count!=2||strcmp(s.rules[0],"ads.example.com")||
           strcmp(s.rules[1],"b-2.example.org"))return 2;
        int ready=open("ready",O_WRONLY|O_CREAT|O_EXCL,0600);
        if(ready<0||close(ready))return 3;
        for(int i=0;i<500 && access("release",F_OK);i++)usleep(10000);
        return close(lock);
    }
    char buf[4096];
    size_t n=fread(buf,1,sizeof(buf),stdin);
    FILE *in=fmemopen(buf,n,"r");
    if(!in||!n||n>=sizeof(buf))return 2;
    gs_input(NULL,in,(int)n,NULL);
    fclose(in);
    gs_output(NULL,stdout);
    return 0;
}
'''

SCRIPT = r'''
set -eu
cd /tmp
umask 077
test "$(uname -m)" = aarch64
cc -Wall -Werror -std=gnu11 -Os -I/src -x c - -lcrypto -o probe
zero=00000000000000000000000000000000
empty='{"ok":true,"revision":"00000000000000000000000000000000","rules":[],"rollback":false}'
pair='ads.example.com
b-2.example.org'
call() { printf 'filter:%s' "$1" | ./probe "${2:-}"; }
bad() {
    test "$(call "$2" "${3:-}")" = "{\"ok\":false,\"error\":\"filter_$1\"}"
}
revision() {
    rev=$(printf '%s' "$1" | sed -n 's/^{"ok":true,"revision":"\([a-f0-9]*\)",.*/\1/p')
    test "${#rev}" = 32
    test "$rev" != "$zero"
}
test "$(call list)" = "$empty"
./probe missing
bad unavailable list http
bad no_rollback "rollback $zero"
bad invalid "clear $zero "
bad invalid 'set z'
bad conflict 'set 11111111111111111111111111111111
ads.example.com'
for name in '' 'com' 'co.uk' 'com.cn' 'github.io' '127.0.0.1' '::1' 'a.local' 'a.lan' \
    'a.test' 'a.example' 'a.onion' 'home.arpa' 'x.internal' 'x.invalid' 'x.localhost' \
    '.example.com' 'ads..example.com' '-a.com' 'a-.com' 'a.com.' 'a.123' 'a.XYZ' \
    'a.b' '广告.example.com' '*.example.com' '#foo.com' 'x.com:443' 'a.com ' \
    'a_b.com' '||ad.com^' 'http://a.com' 'a.com/' 'a;cmd.com' 'a.com
a.com' 'a.com
' 'a.com

b.com' "$(printf '%064d.net' 0)"; do
    bad invalid "set $zero
$name"
done
bad invalid "set $zero
$(printf '%063d.%060d.net' 0 0)"
test ! -e home
first=$(call "set $zero
$pair")
revision "$first"; a=$rev
test "$first" = "{\"ok\":true,\"revision\":\"$a\",\"rules\":[\"ads.example.com\",\"b-2.example.org\"],\"rollback\":false}"
dir=home/filter
for d in home "$dir"; do test "$(stat -c '%a:%u' "$d")" = 700:0; done
for f in rules lock; do test "$(stat -c '%a:%u:%h' "$dir/$f")" = 600:0:1; done
test "$(call "set $a
$pair")" = "$first"
bad conflict "clear $zero"
bad no_rollback "rollback $a"
if printf status | ./probe | grep -qF 'ads.example.com'; then exit 1; fi
./probe hold &
worker=$!
for i in $(seq 1 100); do test ! -f ready || break; sleep .01; done
test -f ready
test "$(call list)" = "$first"
bad busy "clear $a"
bad busy "rollback $a"
bad busy "set $a
another.example.com"
touch release
wait "$worker"
for fault in low ro; do
    bad storage "set $a
other.example.net" "$fault"
    test "$(call list)" = "$first"
    test ! -e "$dir/.new"
done
many=$(for i in $(seq 1 16); do printf '%063d.%059d.net\n' "$i" 0; done)
test "${#many}" = 2047
bad invalid "set $a
$many
other.example.com"
over=$(seq 1 17 | sed 's/$/.com/')
bad invalid "set $a
$over"
rc=0
call "set $a
$many" before || rc=$?
test "$rc" = 88
test -f "$dir/.new"
test "$(call list)" = "$first"
rc=0
call "set $a
$many" after || rc=$?
test "$rc" = 88
test ! -e "$dir/.new"
second=$(call list)
revision "$second"; b=$rev
test "$a" != "$b"
echo "$second" | grep -qF '"rollback":true'
bad conflict "rollback $a"
back=$(call "rollback $b")
revision "$back"; c=$rev
test "$a" != "$c"
test "$b" != "$c"
test "$(echo "$first" | sed "s/$a/$c/")" = "$back"
bad no_rollback "rollback $c"
test "$(call list)" = "$back"
echo preserve >home/preferences
for f in rules lock; do
    mv "$dir/$f" saved
    ln -s /tmp/saved "$dir/$f"
    bad storage list
    bad storage "clear $c"
    rm "$dir/$f"
    ln saved "$dir/$f"
    bad storage list
    rm "$dir/$f"
    mkfifo "$dir/$f"
    bad storage list
    rm "$dir/$f"
    mv saved "$dir/$f"
    chmod 644 "$dir/$f"
    bad storage list
    chmod 600 "$dir/$f"
done
ln -s /tmp/home/preferences "$dir/.new"
bad storage "clear $c"
test "$(cat home/preferences)" = preserve
rm "$dir/.new"
cp "$dir/rules" saved
printf X | dd of="$dir/rules" bs=1 seek=48 conv=notrunc 2>/dev/null
bad storage list
bad storage "set $c
other.example.org"
mv saved "$dir/rules"
test "$(call list)" = "$back"
latest=$(call "set $c
another.example.net")
revision "$latest"
test "$(call "clear $rev")" = "$empty"
test "$(ls -A "$dir")" = lock
test "$(call list)" = "$empty"
test "$(cat home/preferences)" = preserve
./probe missing
echo 'PASS ARM64 filter lists, private files, input bounds, trial lock, revisions, interruption, undo and deletion'
'''


if __name__ == '__main__':
    cmd = ['docker', 'run', '-i', '--rm', '--pull=never', '--network=none',
           '--read-only', '--platform=linux/arm64', '--cap-drop=ALL',
           '--security-opt=no-new-privileges', '--pids-limit=48', '--memory=192m',
           '--tmpfs=/tmp:rw,exec,nosuid,nodev,size=32m,mode=1777',
           '-v', f'{ROOT}/src:/src:ro', 'gs7-dev:arm64', 'sh', '-ec', SCRIPT]
    subprocess.run(cmd, input=SOURCE, text=True, timeout=120, check=True)
