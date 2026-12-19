"""Characterize ddns-go v6.18.2 offline lifecycle, not service readiness.

Uses the exact same trusted archive, isolated Docker settings and cleanup as
ddns_runtime.py. Duplicate starts and surviving malformed YAML are observations
of upstream behavior, not guarantees that it is safe to enable the service.
"""
import argparse
from pathlib import Path
import subprocess

import ddns_runtime


PROBE = r"""
umask 077
cd /run
cat > ddns-go
echo "$1  ddns-go" | sha256sum -c -
chmod 500 ddns-go
mkdir private
config=/run/private/config.yaml
printf '{}\n' > good
printf 'dnsconf: [\n' > broken
cp good "$config"
samples=0

check_config() {
    test "$(stat -c '%a:%u' private)" = 700:65534
    test "$(stat -c '%a:%u' "$config")" = 600:65534
    cmp "$1" "$config"
}

start() {
    ./ddns-go -noweb -c "$config" </dev/null >"$1.log" 2>&1 &
    pid=$!
}

watch() {
    for i in 1 2 3 4 5; do
        sleep 0.2
        for child in "$@"; do
            test "$(readlink /proc/$child/exe)" = /run/ddns-go
        done
        for table in tcp tcp6 udp udp6; do
            test -r "/proc/net/$table"
        done
        awk '$4 == "0A" {exit 1}' /proc/net/tcp /proc/net/tcp6
        awk '$4 == "07" {exit 1}' /proc/net/udp /proc/net/udp6
        samples=$((samples+1))
    done
}

stop() {
    kill -TERM "$1"
    status=0
    wait "$1" 2>/dev/null || status=$?
    test "$status" = 143 || { echo "unexpected exit $status" >&2; exit 1; }
    test ! -e "/proc/$1"
}

check_config good
start initial
first=$pid
watch "$first"
start duplicate
second=$pid
test "$first" != "$second"
watch "$first" "$second"
echo 'OBSERVED two simultaneous instances using the same configuration'
stop "$second"
watch "$first"
stop "$first"
check_config good

start restart
watch "$pid"
stop "$pid"
check_config good
echo 'PASS restart with unchanged empty config (directory 0700, file 0600)'

cp broken "$config"
start malformed
watch "$pid"
grep -q 'Exception: yaml:' malformed.log
grep -q 'Waiting for network connection' malformed.log
stop "$pid"
check_config broken
echo 'OBSERVED YAML error logged but process remained alive waiting for network'

cp good "$config"
start restored
watch "$pid"
stop "$pid"
check_config good
if grep -q 'Exception: yaml:' restored.log; then exit 1; fi
echo "PASS restored empty config, five SIGTERM exits (143), $samples IPv4/IPv6 samples without TCP listeners or unconnected UDP sockets"
echo 'Offline observations only: no singleton guard or readiness check provided here'
"""


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path, help=ddns_runtime.ARCHIVE)
    parser.add_argument('checksums', type=Path, help='release checksums.txt')
    args = parser.parse_args()
    try:
        binary = ddns_runtime.executable(args.archive, args.checksums)
        ddns_runtime.run(binary, probe=PROBE)
    except (ValueError, OSError, subprocess.SubprocessError) as exc:
        parser.error(str(exc))
