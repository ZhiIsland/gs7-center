"""Observe the pinned ddns-go client against two loopback-only HTTP fixtures.

Uses the same cached ARM64 Alpine image, verified file hashes, network=none,
unprivileged user, tmpfs and forced cleanup as ddns_runtime.py. A blocked
network prerequisite is an observation, not evidence of a working DNS update.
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
# Never launch if a non-loopback interface is visible.
test "$(awk -F: 'NR>2 {gsub(/ /,"",$1);print $1}' /proc/net/dev)" = lo

cat > config.yaml <<'YAML'
dnsconf:
  - ipv4:
      enable: true
      gettype: url
      url: "http://127.0.0.1:18080/ip"
      domains: ["router.example.invalid"]
    ipv6:
      enable: false
    dns:
      name: callback
      id: "http://127.0.0.1:18080/update?record=#{recordType}&domain=#{domain}&ip=#{ip}"
YAML

# Process a single HTTP GET per connection. Record only literal event names.
mkfifo response
: > events
(
    while :; do
        nc -l -s 127.0.0.1 -p 18080 < response | {
            IFS=' ' read -r method path version || exit 1
            cr=$(printf '\r')
            while IFS= read -r line; do
                test "$line" = "$cr" && break
            done
            status='200 OK'
            case "$method $path" in
                'GET /ip') event=source; body='192.0.2.42' ;;
                'GET /update?record=A&domain=router.example.invalid&ip=192.0.2.42')
                    event=callback; body=ok ;;
                *) event=unexpected; body=error; status='400 Bad Request' ;;
            esac
            echo "$event" >> events
            printf 'HTTP/1.1 %s\r\nConnection: close\r\nContent-Length: %s\r\n\r\n%s' \
                "$status" "${#body}" "$body"
        } > response
    done
) &
server=$!

# Verify the mock independently, then discard the self-test events.
get() {
    for attempt in 1 2 3 4 5; do
        if wget -T 1 -qO - "http://127.0.0.1:18080/$1"; then return 0; fi
        sleep 0.1
    done
    return 1
}
test "$(get ip)" = '192.0.2.42'
test "$(get 'update?record=A&domain=router.example.invalid&ip=192.0.2.42')" = ok
test "$(cat events)" = "$(printf 'source\ncallback')"
: > events
echo 'PASS mock-only self-test: local address source and A record callback'

./ddns-go -noweb -c /run/config.yaml </dev/null > client.log 2>&1 &
client=$!
for sample in $(seq 1 33); do
    sleep 0.2
    test "$(readlink /proc/$client/exe)" = /run/ddns-go
    kill -0 "$server"
    # Only the fixture may listen. 18080 decimal is 46A0 in /proc/net/tcp.
    awk '$4=="0A" && $2!="0100007F:46A0" {exit 1}' /proc/net/tcp /proc/net/tcp6
    if grep -qx callback events; then break; fi
done
kill -TERM "$client"
status=0
wait "$client" 2>/dev/null || status=$?
test "$status" = 143 || test "$status" = 0
kill -TERM "$server"
wait "$server" 2>/dev/null || :
if grep -q 'Exception: yaml:' client.log; then
    echo 'FAIL upstream YAML parse error' >&2
    exit 1
fi
if grep -qx unexpected events; then
    echo 'FAIL unexpected loopback request' >&2
    exit 1
fi
if grep -qx source events && grep -qx callback events; then
    echo 'OBSERVED client requested local IP and sent expected local A callback'
elif test ! -s events && grep -q 'Waiting for network connection: lookup alidns.aliyuncs.com' client.log &&
     grep -q 'Retry after 5s' client.log; then
    count=$(grep -c 'Waiting for network connection:' client.log)
    echo "BLOCKED upstream network check: alidns.aliyuncs.com lookup, 5s retry, $count waits observed"
    echo 'Client requests: IP source 0, callback 0. No update verified.'
else
    echo 'FAIL inconclusive client behavior' >&2
    exit 1
fi
"""


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path, help=ddns_runtime.ARCHIVE)
    parser.add_argument('checksums', type=Path, help='release checksums.txt')
    args = parser.parse_args()
    try:
        ddns_runtime.run(ddns_runtime.executable(args.archive, args.checksums), probe=PROBE)
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        # CalledProcessError includes the entire shell harness. Keep diagnostics small.
        parser.error(type(exc).__name__)
