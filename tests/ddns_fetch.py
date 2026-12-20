"""Offline CLI download test with the pinned local archive and a fake curl.

Requires a cached gs7-dev:arm64 image with libz. If it lacks zlib-dev, use
only zlib.h and zconf.h from an existing read-only GS7 validation volume.
Only the test build can run, targeting a temporary directory in the container.
"""
import os
from pathlib import Path
import subprocess

import ddns_runtime
from volume_ddns import SETUP

ROOT = Path(__file__).resolve().parents[1]
IMAGE = 'gs7-dev:arm64'
PROBE = r"""
set -eu
umask 077
cd /tmp
test "$(awk -F: 'NR>2{gsub(/ /,"",$1); print $1}' /proc/net/dev)" = lo
if test ! -e /usr/include/zlib.h; then tar -xof -; fi
cp /release.tar.gz release
echo "$1  release" | sha256sum -c -
chmod 444 release
build(){
    cc -Wall -Wextra -Werror -std=c11 -Os -I/tmp -I/src "$@" /installer.c -lcrypto -l:libz.so.1
}
build -DGS_DDNS_FETCH=1 -o production
build '-DGS_HOME="/tmp/test-center"' -o disabled
build '-DGS_HOME="/tmp/test-center"' -DGS_DDNS_FETCH=1 -o ctl
# Only the failure-injection build shortens the timeout. The release pins
# remain unchanged. Also check that a wrong extraction offset fails closed.
sed 's/^#define DDNS_FETCH_MS 55000$/#define DDNS_FETCH_MS 400/' /src/ddns_fetch.h > ddns_fetch.h
build '-DGS_HOME="/tmp/test-center"' -DGS_DDNS_FETCH=1 -o short
sed 's/^#define DDNS_OFFSET 23552U$/#define DDNS_OFFSET 23551U/' /src/ddns_fetch.h > ddns_fetch.h
build '-DGS_HOME="/tmp/test-center"' -DGS_DDNS_FETCH=1 -o wrong
rm ddns_fetch.h

cat > /usr/sbin/curl <<'SH'
#!/bin/sh
set -eu
test "$(id -u)" = 48731 && test "$(id -g)" = 48731 || exit 90
grep -q '^NoNewPrivs:.*1' /proc/self/status
test ! -e /proc/$$/fd/9
test -z "${HTTPS_PROXY-}${HOME-}${CURL_HOME-}${FAKE_SECRET-}"
test "$(readlink /proc/$$/fd/0)" = /dev/null
test "$(readlink /proc/$$/fd/2)" = /dev/null
test "$*" = '-q --fail --silent --location --proto =https --proto-redir =https --max-redirs 4 --connect-timeout 8 --max-time 50 --max-filesize 4319464 --cacert /rom/etc/ssl/certs/ca-certificates.crt -- https://github.com/jeessy2/ddns-go/releases/download/v6.18.2/ddns-go_6.18.2_linux_arm64.tar.gz'
echo 'mock diagnostics must be suppressed' >&2
case "$(cat /tmp/mode)" in
    short) head -c 4319463 /tmp/release ;;
    long) cat /tmp/release; printf x ;;
    corrupt) printf X; tail -c +2 /tmp/release ;;
    exit) cat /tmp/release; exit 22 ;;
    signal) cat /tmp/release; kill -TERM $$ ;;
    timedout) exit 28 ;;
    hang) exec sleep 10 ;;
    closed) cat /tmp/release; exec 1>&-; exec sleep 10 ;;
    valid) exec cat /tmp/release ;;
    *) exit 91 ;;
esac
SH
chmod 755 /usr/sbin/curl
export HTTPS_PROXY=http://example.invalid HOME=/tmp CURL_HOME=/tmp FAKE_SECRET=synthetic
exec 9<release
expect(){
    want=$1; shift
    rc=0
    result=$("$@" 2>errors) || rc=$?
    test ! -s errors
    case "$want" in
        *:*) code=0; json="{\"ok\":true,\"state\":\"${want%:*}\",\"changed\":${want#*:}}" ;;
        *) code=1; json="{\"ok\":false,\"error\":\"$want\"}" ;;
    esac
    if test "$rc" != "$code" || test "$result" != "$json"; then
        echo "expected $json got $result ($rc)" >&2
        exit 1
    fi
}
mode(){
    echo "$1" > mode
    chmod 644 mode
}
home=/tmp/test-center
client=$home/ddns-go/client
expect usage ./disabled download
expect usage ./ctl download https://example.invalid
mode short; expect invalid_archive ./ctl download
mode long; expect invalid_archive ./ctl download
mode corrupt; expect invalid_archive ./ctl download
mode valid; expect invalid_payload ./wrong download
mode exit; expect download ./ctl download
mode signal; expect download ./ctl download
mode timedout; expect timeout ./ctl download
mode hang; expect timeout ./short download
mode closed; expect timeout ./short download
test ! -e "$home"
echo 'PASS download disabled, argument rejection, size, both hashes, bad exits and deadlines'
mode valid
expect installed:true ./ctl download
echo "$2  $client" | sha256sum -c -
test "$(stat -c '%u:%a:%h' "$client")" = 0:500:1
before=$(stat -c '%i:%y' "$client")
expect installed:false ./ctl download
mode corrupt; expect invalid_archive ./ctl download
test "$before" = "$(stat -c '%i:%y' "$client")"
expect verified:false ./ctl verify
expect absent:true ./ctl remove
test -z "$(ls -A "$home/ddns-go")"
cat > web.c <<'C'
#define GS_HOME "/tmp/test-center"
#define GS_DDNS_CTL "/tmp/ctl"
#define GS_DDNS_WEB 1
#define GS_VOLUME_CTL "/tmp/volume"
#include "center_api.h"
int main(int argc,char **argv){
 if(argc!=2)return 2;
 FILE *in=fmemopen(argv[1],strlen(argv[1]),"r");
 if(!in)return 3;
 gs_input(NULL,in,strlen(argv[1]),NULL);
 fclose(in);
 gs_output(NULL,stdout);
 return 0;
}
C
cc -Os -Wall -Werror -I/src web.c -lcrypto -o web
for scenario in corrupt valid; do
    mode "$scenario"
    job=$(./web ddns:download | sed -n 's/.*"jobId":"\([a-f0-9]*\)".*/\1/p')
    test "${#job}" = 32
    for i in $(seq 1 100); do
        result=$(./web "ddns:poll $job")
        case "$result" in *running*) sleep .05;; *) break;; esac
    done
    if [ "$scenario" = corrupt ]; then
        echo "$result" | grep '"state":"failed"'
        test ! -e "$client"
    else
        echo "$result" | grep '"state":"installed"'
        expect verified:false ./ctl verify
        ./web ddns:remove | grep '"state":"absent"'
        test ! -e "$client"
    fi
done
echo 'PASS fixed curl arguments, low privilege, fd/environment isolation, install, repeat and cleanup'
"""


# Keep the real volume worker, download helper, hashes and web dispatch.
# Substitute only mount metadata and curl. The web worker runs from /.
USB = SETUP.split('if [ "$(id -u)" != 0 ];')[0].replace(
    '/work/home','/tmp/test-center').replace('/work/ctl','/tmp/ctl').replace('cd /work','cd /tmp')
USB += r"""
cat >volume <<'SH'
#!/bin/sh
cd /tmp
exec ./fixture "$@"
SH
chmod 700 volume
echo 'MemAvailable: 1048576 kB' >meminfo
printf '%s\n' "$token" >"$mnt/.gs7-volume-id"
awk '$5=="/tmp/mnt/fixture"' /proc/self/mountinfo | sed 's/ - tmpfs / - ext4 /' >ext4
cp ext4 mountinfo
disk=$mnt/gs7-plugins/ddns-go
run 2 ddns-install other
run 1 ddns-install ddns-go
run 0 prepare ddns-go 10879138 67108864
echo 'MemAvailable: 65535 kB' >meminfo
run 8 ddns-install ddns-go
echo 'MemAvailable: 1048576 kB' >meminfo
mode timedout; run 124 ddns-install ddns-go
mode corrupt; run 10 ddns-install ddns-go
test ! -e "$client"
test -z "$(ls -A "$disk")"
mode valid
if ./ctl download-anonymous >named; then exit 1; fi
test ! -s named
for fault in interrupt late_loss ioerror; do
    touch "$fault"
    if [ "$fault" = interrupt ]; then run 3 ddns-install ddns-go
    else run 1 ddns-install ddns-go; fi
    rm "$fault"
    cp ext4 mountinfo
    test -z "$(ls -A "$disk")"
done
for scenario in corrupt valid; do
    mode "$scenario"
    job=$(./web "volume:ddns-install fixture $dev $token ddns-go" | sed -n 's/.*"jobId":"\([a-f0-9]*\)".*/\1/p')
    test "${#job}" = 32
    for i in $(seq 1 100); do
        result=$(./web "volume:poll $job")
        case "$result" in *running*) sleep .05;; *) break;; esac
    done
    if [ "$scenario" = corrupt ]; then
        echo "$result" | grep '"error":"download"'
        test ! -e "$disk/client"
    else
        echo "$result" | grep '"state":"ready"'
    fi
done
test ! -e "$client"
test -z "$(ls -A "$home/ddns-go")"
echo "$2  $disk/client" | sha256sum -c -
test "$(stat -c '%u:%a:%h' "$disk/client")" = 0:500:1
run 0 ddns-check ddns-go
run 1 ddns-install ddns-go
run 0 ddns-remove ddns-go
echo 'PASS direct anonymous USB install via web, no JFFS client, low memory, timeout, corruption, interruption, loss and no overwrite'
"""


def main():
    cache = ROOT / 'out/ddns-eval'
    archive = cache / ddns_runtime.ARCHIVE
    ddns_runtime.executable(archive, cache / 'checksums.txt')
    # The old development image ships libz.so.1 without headers. Stage only
    # the two trusted headers in tmpfs. Never mount build data for mock curl.
    base = ['docker', 'run', '--rm', '--pull=never', '--network=none', '--read-only',
            '--platform=linux/arm64', '--cap-drop=ALL', '--security-opt=no-new-privileges']
    headers = b''
    volume = os.environ.get('GS7_VOLUME', 'gs7-58624-validation')
    if not subprocess.run(['docker', 'volume', 'inspect', volume],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30).returncode:
        path = '/work/src/asuswrt/release/src-mtk-7988_7990/router/zlib'
        headers = subprocess.check_output([
            *base, '--mount', f'type=volume,source={volume},target=/work,readonly',
            IMAGE, 'tar', 'chf', '-', '-C', path, 'zlib.h', 'zconf.h'], timeout=120)
    cmd = ['docker', 'create', '-i', '--init', '--pull=never', '--platform=linux/arm64',
           '--network=none', '--read-only', '--cap-drop=ALL', '--cap-add=SETUID',
           '--cap-add=SETGID', '--cap-add=KILL', '--security-opt=no-new-privileges',
           '--pids-limit=48', '--memory=192m',
           '--tmpfs=/tmp:rw,exec,nosuid,nodev,size=80m,mode=1777',
           '--tmpfs=/usr/sbin:rw,exec,nosuid,nodev,size=1m,mode=0755',
           '--tmpfs=/tmp/mnt/fixture:rw,noexec,nosuid,nodev,size=128m,mode=0700',
           '-v',str(ROOT/'tools/volume_probe.c')+':/volume_probe.c:ro',
           '-v', str(archive)+':/release.tar.gz:ro',
           '-v', str(ROOT/'tools/ddns_install.c')+':/installer.c:ro',
           '-v', str(ROOT/'src')+':/src:ro', IMAGE, 'sh', '-ec',
           PROBE+USB, 'probe',
           ddns_runtime.ARCHIVE_SHA, ddns_runtime.BINARY_SHA]
    cid = subprocess.check_output(cmd, text=True, timeout=90).strip()
    try:
        subprocess.run(['docker', 'start', '-ai', cid], input=headers,
                       check=True, timeout=120)
    finally:
        subprocess.run(['docker', 'rm', '-f', cid], check=True, timeout=90, stdout=subprocess.DEVNULL)


if __name__ == '__main__':
    main()
