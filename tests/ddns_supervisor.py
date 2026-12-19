"""Offline tests for the P7 supervisor prototype. Uses local ddns-go v6.18.2
and a cached ARM64 Alpine image. No device, network, credentials or host mount.
"""
import argparse
from pathlib import Path
import subprocess

import ddns_runtime


SETUP = r"""
umask 077
cd /run
cat > ddns-go
echo "$1  ddns-go" | sha256sum -c -
chmod 500 ddns-go
mkdir private
printf '{}\n' > private/config.yaml
cp private/config.yaml control.yaml
cat > supervisor.sh <<'SUPERVISOR'
"""

TEST = r"""SUPERVISOR

alive() {
    test "$(readlink "/proc/$1/exe")" = /run/ddns-go
}

# Match the direct child of this supervisor, never a saved PID from disk.
await_child() {
    for step in $(seq 1 60); do
        for proc in /proc/[0-9]*; do
            candidate=${proc##*/}
            if [ "$candidate" != "${1:-}" ] && alive "$candidate" && awk -v p="$owner" \
                '$1=="PPid:" && $2==p {ok=1} END{exit !ok}' "$proc/status"; then
                child=$candidate
                sleep 0.2
                alive "$child"
                alive "$other"
                awk '$4=="0A" {exit 1}' /proc/net/tcp /proc/net/tcp6
                return 0
            fi
        done
        sleep 0.05
    done
    echo "supervised child missing" >&2
    exit 1
}

expect_exit() {
    code=0
    wait "$1" 2>/dev/null || code=$?
    test "$code" = "$2" || { echo "expected $2, got $code" >&2; exit 1; }
}

check_stopped() {
    test ! -e "/proc/$child"
    alive "$other"
    flock -n private/service.lock true
}

# A second instance with the identical executable must survive every stop.
./ddns-go -noweb -c /run/control.yaml </dev/null >/dev/null 2>&1 &
other=$!
sleep 0.2
alive "$other"

printf 'dnsconf: [\n' > private/config.yaml
sh supervisor.sh &
expect_exit "$!" 78
flock -n private/service.lock true
cp control.yaml private/config.yaml
echo 'PASS malformed fixture refused before startup'

sh supervisor.sh &
owner=$!
await_child
sh supervisor.sh &
expect_exit "$!" 75
alive "$child"
kill -TERM "$owner"
expect_exit "$owner" 0
check_stopped
echo 'PASS concurrent start refused, isolated stop and lock release'

sh supervisor.sh &
owner=$!
await_child
first=$child
kill -KILL "$first"
await_child "$first"
test "$child" != "$first"
test ! -e "/proc/$first"
sh supervisor.sh &
expect_exit "$!" 75
kill -KILL "$child"
expect_exit "$owner" 137
check_stopped
echo 'PASS one restart after crash, second crash ends supervision and unlocks'

sh supervisor.sh &
owner=$!
await_child
kill -TERM "$owner"
expect_exit "$owner" 0
check_stopped
cmp control.yaml private/config.yaml
echo 'PASS explicit restart, unrelated instance preserved, empty fixture unchanged'

# If the supervisor dies, the inherited lock prevents a duplicate until
# the orphan exits. Simulate that exit using only the child's observed PID.
sh supervisor.sh &
owner=$!
await_child
kill -KILL "$owner"
expect_exit "$owner" 137
alive "$child"
sh supervisor.sh &
expect_exit "$!" 75
alive "$child"
kill -TERM "$child"
for step in $(seq 1 60); do
    if [ ! -e "/proc/$child" ]; then break; fi
    sleep 0.05
done
check_stopped
echo 'PASS child retains lock across supervisor crash until child exits'
kill -TERM "$other"
expect_exit "$other" 143
"""


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path, help=ddns_runtime.ARCHIVE)
    parser.add_argument('checksums', type=Path, help='release checksums.txt')
    args = parser.parse_args()
    try:
        binary = ddns_runtime.executable(args.archive, args.checksums)
        supervisor = Path(__file__).with_suffix('.sh').read_text('utf-8')
        ddns_runtime.run(binary, probe=SETUP + supervisor + TEST)
    except (ValueError, OSError, subprocess.SubprocessError) as exc:
        parser.error(str(exc))
