"""Read-only Linux probe, tested on disposable isolated tmpfs mounts only.
Requires the local gs7-dev:arm64 GCC image. No bind mount or image pull.
"""
from pathlib import Path
import subprocess


source = (Path(__file__).resolve().parents[1]/'tools/volume_probe.c').read_text()
script = r'''
set -eu
umask 077
cd /tmp
test "$(id -u)" = 65534
cat > probe.c <<'PROBE_SOURCE'
''' + source + r'''
PROBE_SOURCE
cc -std=c11 -Wall -Wextra -Werror -O2 -o probe probe.c

# The test driver, never the probe, prepares each temporary fixture.
mnt=/fixtures
plugin=$mnt/gs7-plugins/demo
marker=$mnt/.gs7-volume-id
token=gs7-synthetic-volume-01
dev=$(awk '$5=="/fixtures" {print $3}' /proc/self/mountinfo)
test -n "$dev"
expect() {
    wanted=$1
    shift
    rc=0
    "$@" 2>/tmp/last-error || rc=$?
    if [ "$rc" != "$wanted" ]; then
        cat /tmp/last-error
        echo "expected $wanted got $rc for $*" >&2
        exit 1
    fi
}
standard() {
    expect "$1" ./probe "$mnt" "$dev" "$token" demo 1024 1024
}
standard 1
test -z "$(ls -A "$mnt")"
printf '%s\n' "$token" > "$marker"
standard 1
test ! -e "$mnt/gs7-plugins"
mkdir -p "$plugin"
standard 0
expect 1 ./probe "$mnt" "1:999" "$token" demo 1 0
expect 2 ./probe "$mnt" "1:2:3" "$token" demo 1 0
expect 2 ./probe "$mnt" ":" "$token" demo 1 0
expect 1 ./probe "$mnt" "$dev" gs7-different-token demo 1 0
expect 1 ./probe "$mnt/gs7-plugins" "$dev" "$token" demo 1 0
expect 1 ./probe "$mnt" "$dev" "$token" missing 1 0
test ! -e "$mnt/gs7-plugins/missing"
expect 1 ./probe "$mnt" "$dev" "$token" demo 1 4194304
expect 1 ./probe "$mnt" "$dev" "$token" demo 18446744073709551615 0
expect 2 ./probe "$mnt" "$dev" "$token" demo 18446744073709551615 1
expect 2 ./probe "$mnt" "$dev" "$token" demo 0 0
expect 2 ./probe "$mnt" "$dev" "$token" demo 1 -1
expect 2 ./probe "$mnt" "$dev" "$token" ../demo 1 0
expect 2 ./probe "$mnt/../fixtures" "$dev" "$token" demo 1 0
expect 2 ./probe "$mnt/" "$dev" "$token" demo 1 0
expect 2 ./probe "$mnt" "$dev" "$token" /tmp 1 0
rodev=$(awk '$5=="/readonly" {print $3}' /proc/self/mountinfo)
test -n "$rodev"
expect 1 ./probe /readonly "$rodev" "$token" demo 1 0
echo "PASS mountinfo, registration, capacity, traversal and missing paths"

for part in "$plugin" "$mnt/gs7-plugins" "$marker"; do
    mv "$part" "$part.saved"
    ln -s "$part.saved" "$part"
    standard 1
    unlink "$part"
    mv "$part.saved" "$part"
done
ln "$marker" "$mnt/duplicate"
standard 1
unlink "$mnt/duplicate"
mv "$marker" "$marker.saved"
mkfifo "$marker"
standard 1
unlink "$marker"
printf '%s\nextra\n' "$token" > "$marker"
standard 1
mv "$marker.saved" "$marker"
chmod 644 "$marker"
standard 1
chmod 400 "$marker"
standard 0
for path in "$plugin" "$mnt/gs7-plugins" "$mnt"; do
    chmod 500 "$path"
    standard 1
    chmod 777 "$path"
    standard 1
    chmod 700 "$path"
done
standard 0
test -z "$(ls -A "$plugin")"
test "$(cat "$marker")" = "$token"
echo "PASS permissions, symlinks, hard links, original marker and empty plugin directory"

# Compile an isolated test variant, delaying the first capacity probe only.
# The production binary has no configurable delays or test hooks.
cat > simulate.c <<'SIMULATE'
#define _GNU_SOURCE
#include <unistd.h>
#include <sys/statvfs.h>
static int sample_delay(int fd, struct statvfs *space) {
    static int count;
    if (!count++) {
        if (write(1,"ready\n",6)!=6) return -1;
        usleep(DELAY);
    }
    return fstatvfs(fd,space);
}
#define fstatvfs sample_delay
#include "probe.c"
SIMULATE
cc -std=c11 -Wall -Wextra -Werror -O2 -DDELAY=400000 -o change simulate.c
./change "$mnt" "$dev" "$token" demo 1 0 > /tmp/ready &
pid=$!
for n in $(seq 1 50); do
    test -s /tmp/ready && break
    sleep 0.01
done
test -s /tmp/ready
mv "$plugin" "$plugin.old"
mkdir "$plugin"
rc=0
wait "$pid" || rc=$?
test "$rc" = 1
cc -std=c11 -Wall -Wextra -Werror -O2 -DDELAY=6000000 -o stalled simulate.c
expect 124 ./stalled "$mnt" "$dev" "$token" demo 1 0
standard 0
echo "PASS replacement between samples, isolated timeout and retry"

# Only this test build substitutes snapshots of procfs. No mount operations.
# After the final fstatvfs, the probe must reject stale path or mount state.
cat > snapshots.c <<'SNAPSHOTS'
#define _GNU_SOURCE
#include <stdio.h>
#include <string.h>
#include <sys/statvfs.h>
#include <unistd.h>
static int sampled;
static int count_space(int fd,struct statvfs *space) {
    int rc=fstatvfs(fd,space);
    if (++sampled==2 && !access("/tmp/drop-path",F_OK)) {
        /* Test driver renames the path, leaving the open directory usable. */
        if (write(1,"ready\n",6)!=6) return -1;
        usleep(400000);
    }
    return rc;
}
static FILE *snapshot(const char *name,const char *mode) {
    if (sampled==2 && !strcmp(name,"/proc/self/mountinfo"))
        return fopen("/tmp/last-mountinfo",mode);
    if (!strncmp(name,"/proc/self/fdinfo/",18) && !access("/tmp/fdinfo",F_OK))
        return fopen("/tmp/fdinfo",mode);
    return fopen(name,mode);
}
#define fstatvfs count_space
#define fopen snapshot
#include "probe.c"
SNAPSHOTS
cc -std=c11 -Wall -Wextra -Werror -O2 -o snapshots snapshots.c
snapshot() {
    expect "$1" ./snapshots "$mnt" "$dev" "$token" demo 1 0
}
awk '$5=="/fixtures"' /proc/self/mountinfo > snapshot-row
mount_id=$(awk '{print $1}' snapshot-row)
cp snapshot-row last-mountinfo
snapshot 0
awk '{$1+=1;print}' snapshot-row > last-mountinfo
snapshot 1
: > last-mountinfo
snapshot 1
rm last-mountinfo
snapshot 1
awk '{$6="ro";print}' snapshot-row > last-mountinfo
snapshot 1
for cover in "$mnt" "$mnt/.gs7-volume-id" "$mnt/gs7-plugins" "$plugin" "$plugin/nested" "$plugin-sibling"; do
    awk -v path="$cover" '{print; $1+=1; $5=path; print}' snapshot-row > last-mountinfo
    if [ "$cover" = "$plugin-sibling" ]; then snapshot 0; else snapshot 1; fi
done
cp snapshot-row last-mountinfo
printf 'mnt_id:\t%s\n' "$mount_id" > fdinfo
snapshot 0
printf 'mnt_id:\t%s\n' "$mount_id" >> fdinfo
snapshot 1
printf 'mnt_id:\t%sbad\n' "$mount_id" > fdinfo
snapshot 1
printf 'mnt_id:\t%s\n' "$((mount_id+1))" > fdinfo
snapshot 1
: > fdinfo
snapshot 1
rm fdinfo
: > drop-path
./snapshots "$mnt" "$dev" "$token" demo 1 0 > /tmp/last-ready &
pid=$!
for n in $(seq 1 50); do
    test -s /tmp/last-ready && break
    sleep 0.01
done
test -s /tmp/last-ready
mv "$plugin" "$plugin.held"
rc=0
wait "$pid" || rc=$?
test "$rc" = 1
test ! -e "$plugin"
mv "$plugin.held" "$plugin"
standard 0
echo "PASS injected mount ID, stacked and nested mounts, stale fdinfo, late path loss"
'''

container = subprocess.check_output([
    'docker', 'create', '-i', '--pull=never', '--network', 'none',
    '--platform', 'linux/arm64', '--user', '65534:65534', '--read-only',
    '--cap-drop=ALL', '--security-opt', 'no-new-privileges', '--pids-limit=64', '--init',
    '--tmpfs', '/tmp:rw,exec,nosuid,nodev,size=16m',
    '--tmpfs', '/fixtures:rw,noexec,nosuid,nodev,size=4m,uid=65534,gid=65534,mode=0700',
    '--tmpfs', '/readonly:ro,noexec,nosuid,nodev,size=4m,uid=65534,gid=65534,mode=0700',
    '--entrypoint', '/bin/sh', 'gs7-dev:arm64', '-s'
], text=True, timeout=15).strip()
try:
    subprocess.run(['docker', 'start', '-ai', container], input=script, text=True, check=True, timeout=60)
finally:
    subprocess.run(['docker', 'rm', '-f', container], check=True, timeout=15, stdout=subprocess.DEVNULL)
