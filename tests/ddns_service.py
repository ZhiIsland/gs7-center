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
cc -Wall -Wextra -Werror -std=c11 -Os -I/src '-DGS_HOME="/tmp/test-center"' -DGS_TEST_DDNS_LEGACY_WAIT /installer.c -lcrypto -o legacy-wait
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
#ifdef STATUS_PROBE
/* Build this entry twice, link both paths into one long-lived web process. */
int STATUS_PROBE(char *response,size_t capacity){
    char query[]="ddns:status";
    https=1;
    FILE *in=fmemopen(query,sizeof(query)-1,"r");
    if(!in)return -1;
    gs_input(NULL,in,sizeof(query)-1,NULL);
    if(fclose(in))return -1;
    FILE *out=fmemopen(response,capacity,"w");
    if(!out)return -1;
    gs_output(NULL,out);
    long n=ftell(out);
    int bad=ferror(out);
    if(fclose(out)||bad||n<1||(size_t)n>=capacity)return -1;
    for(size_t i=0;i<sizeof(gs_op);i++)if(gs_op[i])return -1;
    return (int)n;
}
#else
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
#endif
C
cc -Wall -Werror -Os -I/src web.c -lcrypto -o web
cc -Wall -Werror -Os -I/src -DSTATUS_PROBE=legacy -DGS_TEST_DDNS_LEGACY_STATUS -c web.c -o legacy.o
cc -Wall -Werror -Os -I/src -DSTATUS_PROBE=current -c web.c -o current.o
cat > bench.c <<'C'
#define _GNU_SOURCE
#include <assert.h>
#include <dirent.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
typedef int probe(char *,size_t);
extern probe legacy,current;
static unsigned forks;
extern pid_t __real_fork(void);
pid_t __wrap_fork(void){
    pid_t pid=__real_fork();
    if(pid>0)forks++;
    return pid;
}
static int descriptors(void){
    DIR *d=opendir("/proc/self/fd");
    assert(d);
    int n=0;
    errno=0;
    struct dirent *e;
    while((e=readdir(d)))if(e->d_name[0]!='.')n++;
    assert(!errno && !closedir(d));
    return n-1; /* exclude the directory opened for this check */
}
static long long cpu_us(int who){
    struct rusage r;
    assert(!getrusage(who,&r));
    return (r.ru_utime.tv_sec+r.ru_stime.tv_sec)*1000000LL+
           r.ru_utime.tv_usec+r.ru_stime.tv_usec;
}
static long long wall_us(void){
    struct timespec t;
    assert(!clock_gettime(CLOCK_MONOTONIC,&t));
    return t.tv_sec*1000000LL+t.tv_nsec/1000;
}
/* The old helper can exit just after its WNOHANG check. Reap before the
 * next request to include child CPU and keep the isolated PID limit valid. */
static void request(probe *fn,const char *expected){
    char response[256]={0};
    int size=fn(response,sizeof(response)),status;
    while(waitpid(-1,&status,0)>0)assert(WIFEXITED(status)&&WEXITSTATUS(status)==0);
    assert(errno==ECHILD);
    /* Never print even a malformed response. Match exactly, including
     * length, so extra fields, embedded NULs and secrets fail the test. */
    assert(size==(int)strlen(expected)&&!memcmp(response,expected,size));
}
enum { ROUNDS=6, BATCH=100 };
struct metrics { long long self,child,wall; unsigned spawned; };
static void measure(probe *fn,int round,const char *expected,int fds,struct metrics *total){
    assert(descriptors()==fds);
    unsigned before=forks;
    long long self=cpu_us(RUSAGE_SELF),child=cpu_us(RUSAGE_CHILDREN),wall=wall_us();
    for(int i=0;i<BATCH;i++)request(fn,expected);
    wall=wall_us()-wall;
    child=cpu_us(RUSAGE_CHILDREN)-child;
    self=cpu_us(RUSAGE_SELF)-self;
    unsigned spawned=forks-before;
    assert(spawned==(fn==legacy?BATCH:0));
    assert(descriptors()==fds);
    printf("round=%d path=%s requests=%d web_us=%lld child_us=%lld wall_us=%lld forks=%u fds=%d\n",
        round,fn==legacy?"legacy":"current",BATCH,self,child,wall,spawned,fds);
    total->self+=self;total->child+=child;total->wall+=wall;total->spawned+=spawned;
}
int main(int argc,char **argv){
    int fds=descriptors();
    if(argc==1){
        const char stopped[]="{\"ok\":true,\"state\":\"stopped\",\"dnsVerified\":false,\"settings\":\"missing\"}\n";
        request(legacy,stopped);assert(forks==1);
        request(current,stopped);assert(forks==2);
        assert(descriptors()==fds);
        puts("PASS stopped service still uses one helper per request");
        return 0;
    }
    /* Only the two expected offline event codes are accepted. */
    assert(argc==2&&(!strcmp(argv[1],"0")||!strcmp(argv[1],"1")));
    char expected[160];
    snprintf(expected,sizeof(expected),"{\"ok\":true,\"state\":\"running\",\"dnsVerified\":false,\"startSource\":\"manual\",\"retries\":1,\"activity\":%s,\"lastSuccess\":0}",argv[1]);
    request(legacy,expected);request(current,expected);
    probe *paths[]={legacy,current};
    struct metrics total[2]={{0}};
    for(int i=0;i<ROUNDS;i++)for(int j=0;j<2;j++){
        int k=(i+j)%2;
        measure(paths[k],i+1,expected,fds,&total[k]);
    }
    for(int k=0;k<2;k++)printf("total path=%s requests=%d cpu_us=%lld wall_us=%lld forks=%u fds=%d\n",
        k?"current":"legacy",ROUNDS*BATCH,total[k].self+total[k].child,
        total[k].wall,total[k].spawned,descriptors());
    puts("PASS repeated HTTPS status: exact redacted responses, no growing FD count, no running helper forks");
}
C
cc -Wall -Wextra -Werror -Os bench.c legacy.o current.o -Wl,--wrap=fork -lcrypto -o bench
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
./bench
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
    ./ctl status | grep -q '^{"ok":true,"state":"running","dnsVerified":false,"startSource":"manual","retries":[012],"activity":[01],"lastSuccess":0}$'
    awk '$4=="0A"{exit 1}' /proc/net/tcp /proc/net/tcp6
    pid=$(awk '$1=="Uid:"&&$2==48731 {split(FILENAME,p,"/");print p[3]}' /proc/[0-9]*/status)
    test -n "$pid"
    grep -q '^NoNewPrivs:.*1' "/proc/$pid/status"
    grep -q '^CapEff:.*0000000000000000' "/proc/$pid/status"
    ! grep -a -q 'AAAAA' "/proc/$pid/cmdline"
}
check
./ctl status | grep -q '"retries":0,'
first=$pid
kill -TERM "$first"
sleep 1.5
check
test "$first" != "$pid"
running=$pid
supervisor=$(awk '$1=="PPid:"{print $2}' "/proc/$running/status")
supervisor_fds(){
    set -- /proc/"$supervisor"/fd/*
    test -L "$1"
    echo "$#"
}
activity=$(./ctl status | sed -n 's/.*"activity":\([01]\),"lastSuccess":0}/\1/p')
before=$(supervisor_fds)
timeout 25 ./bench "$activity"
check
test "$running" = "$pid"
test "$(supervisor_fds)" = "$before"
echo "PASS same client and supervisor, supervisor FDs stable at $before"
kill -KILL "$pid"
sleep 1
check
printf ddns:status | ./web | grep -q '"retries":2,'
kill -KILL "$pid"
sleep 1
failure='{"ok":true,"state":"stopped","dnsVerified":false,"settings":"ready","startSource":"manual","retries":2,"exitReason":"exhausted"}'
test "$(./ctl status)" = "$failure"
test "$(printf ddns:status | ./web)" = "$failure"
record=/tmp/.gs7-ddns-boot/exhausted
cp "$record" saved
test "$(stat -c '%u:%a' "$record")" = 0:600
! grep -q 'AAAAA\|example.invalid' "$record"
echo invalid > "$record"
settings ready
cp saved "$record"
expect stopped stop
settings ready
cp saved "$record"
expect configured configure <good
settings ready
expect cleared clear
expect configured configure <good
echo 'PASS retry exhaustion, malformed marker ignored, manual stop and configuration replacement clear old status'
test ! -e "/proc/$pid"
settings ready
expect stopped stop
# P9-07: keep the same official program, settings, container and privileges.
# Observe only the supervisor's procfs counters during the quiet interval.
# Voluntary context switches are a proxy for wakeups, not energy readings.
switches(){
    awk '$1=="voluntary_ctxt_switches:" && $2~/^[0-9]+$/ {n++;value=$2}
         END {if(n!=1)exit 1;print value}' "/proc/$watcher/status"
}
cpu_ticks(){
    awk 'NF>=22 && $14~/^[0-9]+$/ && $15~/^[0-9]+$/ {n++;value=$14+$15}
         END {if(n!=1)exit 1;print value}' "/proc/$watcher/stat"
}
idle(){
    cmp -s good "$conf"
    cmp -s payload "$dir/client"
    test "$("./$1" start)" = '{"ok":true,"state":"running","dnsVerified":false}'
    check
    client=$pid
    watcher=$(awk '$1=="PPid:"{print $2}' "/proc/$client/status")
    test "$(readlink "/proc/$watcher/exe")" = "/tmp/$1"
    sleep 1
    cpu_before=$(cpu_ticks)
    idle_before=$(switches)
    sleep 4
    idle_after=$(switches)
    cpu_after=$(cpu_ticks)
    delta=$((idle_after-idle_before))
    ticks=$((cpu_after-cpu_before))
    check
    test "$client" = "$pid"
    test "$(awk '$1=="PPid:"{print $2}' "/proc/$client/status")" = "$watcher"
    test "$("./$1" stop)" = '{"ok":true,"state":"stopped","dnsVerified":false}'
    test ! -e "/proc/$client"
    for attempt in $(seq 1 40); do
        test -e "/proc/$watcher" || break
        sleep .05
    done
    test ! -e "/proc/$watcher"
    settings ready
    printf 'idle path=%s seconds=4 voluntary_switches=%s cpu_ticks=%s\n' "$1" "$delta" "$ticks"
    # A busy loop can also have few voluntary switches. Reject it separately.
    test "$ticks" -ge 0
    test "$ticks" -le 2
    test "$delta" -ge 0
}
idle legacy-wait
legacy_switches=$delta
idle ctl
test "$legacy_switches" -ge 12
test "$((delta*2))" -lt "$legacy_switches"
echo 'PASS P9-07 lower idle supervisor context switches, no busy loop, both services stopped cleanly'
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
