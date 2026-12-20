"""P6-09 settings CAS in disposable ARM64 tmpfs, no device/network access.

Exercise the real request parser and server HTTPS flag. Only the mount type
and named fault conditions are injected. No mounts or firmware are changed.
"""
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = r"""
set -eu
cd /scratch
umask 077
cat > test.c <<'C'
#define _GNU_SOURCE
#include <assert.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/vfs.h>
#include <unistd.h>
#define GS_HOME "/scratch/center"
#define GS_DDNS_JFFS 1
static int https,published;
static const char *fault;
#define GS_DDNS_WEB https
static int mode(const char *s){return !strcmp(fault,s);}
static int mock_volume(int fd,struct statfs *fs){
    if(fstatfs(fd,fs))return -1;
    if(!mode("unmounted"))fs->f_type=0x24051905UL;
    return 0;
}
static int capacity(int fd,struct statvfs *fs){
    static int n;
    if(fstatvfs(fd,fs))return -1;
    n++;
    if(mode("readonly"))fs->f_flag|=ST_RDONLY;
    if(mode("full"))fs->f_bavail=4096*1024/fs->f_frsize;
    if(mode("late_full")&&n>=3)fs->f_bavail=0;
    return 0;
}
static int publish(int a,const char *b,int c,const char *d){
    if(mode("rename"))return -1;
    int rc=renameat(a,b,c,d);
    if(!rc)published=1;
    return rc;
}
static int sync_fd(int fd){
    if((!published&&mode("sync"))||(published&&mode("late_sync")))return -1;
    if(!published&&mode("bad_stage"))assert(pwrite(fd,"00000",5,0)==5);
    if(!published&&mode("race")){
        int other=open(GS_HOME "/state",O_WRONLY|O_NOFOLLOW);
        assert(other>=0 && write(other,"00110",5)==5 && !close(other));
    }
    return fsync(fd);
}
static ssize_t read_fd(int fd,void *p,size_t n){
    if(published&&mode("late_read"))return -1;
    return read(fd,p,n);
}
#define fstatfs mock_volume
#define fstatvfs capacity
#define renameat publish
#define fsync sync_fd
#define read read_fd
#include "center_api.h"
int main(int argc,char **argv){
    assert(argc==3);
    fault=argv[1];https=!mode("http");
    char payload[256];
    size_t n=strlen(argv[2]);
    assert(n<sizeof(payload)-2);
    memcpy(payload,argv[2],n);
    if(mode("nul")){payload[n++]=0;payload[n++]='x';}
    FILE *in=fmemopen(payload,n,"r");
    assert(in);
    gs_input(NULL,in,n,NULL);
    assert(!fclose(in));
    gs_output(NULL,stdout);
    for(size_t i=0;i<sizeof(gs_op);i++)assert(!gs_op[i]);
    puts("");
    if(mode("concurrent"))printf("%d\n",published);
    return 0;
}
C
cc -Wall -Werror -Os -I/src test.c -lcrypto -o web
restore='settings:restore 11111 10101'
back='settings:restore 10101 11111'
reject(){
    got=$(timeout 3 ./web "$1" "$2")
    test "$got" = "{\"ok\":false,\"error\":\"settings_$3\"}" || {
        echo "unexpected rejection for $1 ($3)" >&2; exit 1
    }
}
./web http status
./web unmounted status
./web readonly status
./web full status
./web normal status
reject http "$restore" rejected
for op in 'settings:restore' 'settings:restore 11111 0111' 'settings:restore 01111 1111x' \
          'settings:restore 11111 101010' 'settings:restore 11111 10101 ' \
          'settings:restore 11111  10101' 'settings:restore 1111x 10101' \
          'settings:restore 11111 10101
' 'settings:restore 11111 ../../x' 'settings:other 11111 00000'; do
    reject normal "$op" rejected
done
test "$(./web nul "$restore")" = '{"ok":false}'
reject normal "$back" conflict
for fault in unmounted full readonly; do reject "$fault" "$restore" storage; done
./web normal 'settings:restore 11111 11111'
test ! -e center
mkdir private
printf 'dummy-private-data' >private/token
ln -s private center
reject normal "$restore" rejected
test "$(ls -A private)" = token
rm center
./web normal "$restore"
test "$(cat center/state)" = 10101
test "$(stat -c '%a:%s:%h' center/state)" = 600:5:1
test "$(stat -c '%a' center)" = 700
mkdir center/ddns-go
cp private/token center/ddns-go/service.json
unchanged(){
    test "$(cat center/state)" = 10101
    test "$(ls -A center | wc -l)" = 2
    cmp -s private/token center/ddns-go/service.json
}
before=$(stat -c '%i:%Y' center/state)
./web normal 'settings:restore 10101 10101'
test "$before" = "$(stat -c '%i:%Y' center/state)"
reject normal "$restore" conflict
(
    exec 9<center
    flock -n 9
    reject normal "$back" busy
    flock -u 9
)
for fault in unmounted readonly full late_full sync rename bad_stage; do
    reject "$fault" "$back" storage
    unchanged
done
chmod 755 center; reject normal "$back" rejected; chmod 700 center
chmod 644 center/state; reject normal "$back" rejected; chmod 600 center/state
ln center/state duplicate; reject normal "$back" rejected; rm duplicate
mv center/state saved
ln -s ../saved center/state; reject normal "$back" rejected; rm center/state
mkfifo center/state; reject normal "$back" rejected; rm center/state
printf '10x01' >center/state; reject normal "$back" rejected
printf '101010' >center/state; reject normal "$back" rejected
mv saved center/state
unchanged
reject race "$back" conflict
test "$(cat center/state)" = 00110
reject late_sync 'settings:restore 00110 10101' uncertain
unchanged
reject late_read "$back" uncertain
test "$(cat center/state)" = 11111
# Two separate writers begin from the same expected state. Only one wins.
./web concurrent "$restore" >one &
pid=$!
./web concurrent 'settings:restore 11111 00000' >two
wait "$pid"
cat one two
./web normal status
stat -f -c '%S' .
cmp -s private/token center/ddns-go/service.json
test "$(ls -A center | wc -l)" = 2
"""


def main():
    args = ['docker', 'run', '-i', '--rm', '--init', '--pull=never', '--network=none',
            '--platform=linux/arm64', '--read-only', '--cap-drop=ALL',
            '--security-opt=no-new-privileges', '--pids-limit=80', '--memory=192m',
            '--tmpfs=/scratch:exec,nosuid,nodev,size=32m,mode=0700', '-e', 'TMPDIR=/scratch',
            '-v', f'{ROOT}/src:/src:ro', 'gs7-dev:arm64', 'sh', '-s']
    output = subprocess.check_output(args, input=SCRIPT, text=True, timeout=120)
    assert 'dummy-private-data' not in output
    (http, unmounted, readonly, low, initial, noop, changed, repeated,
     first, wrote_first, second, wrote_second, final, block) = map(json.loads, output.splitlines())
    assert not {'settingsRestore', 'settingsFreeKiB', 'settingsRequiredKiB'}.intersection(http)
    for bad in (unmounted, readonly):
        assert bad['jffs'] == [-1, -1] and bad['ddnsGo']['freeKiB'] == -1
        assert bad['settingsFreeKiB'] == bad['settingsRequiredKiB'] == -1
    assert low['jffs'][0] == low['ddnsGo']['freeKiB'] == 4096
    assert low['settingsFreeKiB'] == 4096 < low['settingsRequiredKiB']
    order = ('monitor', 'subnet', 'tools', 'storage', 'accel')

    def get_bits(reply):
        assert reply['ok'] and reply['settingsRestore'] is True
        assert reply['settingsFreeKiB'] > reply['settingsRequiredKiB'] == 4096 + block // 1024
        assert 'ddnsGo' in reply and 'memcheck' in reply
        return ''.join(str(reply['enabled'][key]) for key in order)

    assert get_bits(initial) == get_bits(noop) == '11111'
    assert get_bits(changed) == get_bits(repeated) == '10101'
    assert 'volumeControl' not in changed and 'jffs' not in changed
    assert 'volumeControl' in initial and 'jffs' in initial
    assert wrote_first + wrote_second == 1
    winner, loser = (first, second) if wrote_first else (second, first)
    assert not loser['ok'] and loser['error'] in ('settings_conflict', 'settings_busy')
    expected = '10101' if wrote_first else '00000'
    assert get_bits(final) == expected
    # A competing status lock can interfere after the successful rename.
    if winner['ok']:
        assert get_bits(winner) == expected
    else:
        assert winner['error'] == 'settings_uncertain'
    print('PASS HTTPS-only five-switch restore, CAS, readback, races, unsafe files, storage faults and privacy')


if __name__ == '__main__':
    main()
