"""Observe the pinned ddns-go client against two loopback-only HTTP fixtures.

Uses the same cached ARM64 Alpine image, verified file hashes, network=none,
unprivileged user, tmpfs and forced cleanup as ddns_runtime.py. First run the
offline control. In separate containers add one hosts entry for the upstream
connectivity check and exercise IPv4, IPv6, failures, retries and address changes.
Retry and address-change tests shorten the polling interval. This simulates callback
service recovery, not a WAN reconnect or a change in DNS propagation.
Reference: https://github.com/jeessy2/ddns-go/blob/v6.18.2/dns/callback.go#L78-L143
An empty request body selects GET. No authoritative DNS records are involved.
"""
import argparse
from pathlib import Path
import subprocess

import ddns_runtime


PROBE = r"""
scenario=CONTROL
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
      gettype: url
      url: "http://[::1]:18080/ip6"
      domains: ["router.example.invalid"]
    dns:
      name: callback
      id: "http://127.0.0.1:18081/update?record=#{recordType}&domain=#{domain}&ip=#{ip}"
YAML
if test "$scenario" = IPV6; then
    sed -i '/^  - ipv4:/,/^    ipv6:/s/enable: true/enable: false/; /^    ipv6:/,/^    dns:/s/enable: false/enable: true/' config.yaml
fi

# Separate listeners avoid a race between reading the address and immediately
# submitting the callback. Never parse client-controlled data as shell commands.
serve() {
    port=$1
    host=127.0.0.1
    if test "$scenario" = IPV6 && test "$port" = 18080; then host=::1; fi
    fifo=response-$port
    mkfifo "$fifo"
    while :; do
        nc -l -s "$host" -p "$port" < "$fifo" | {
            IFS=' ' read -r method path version || exit 1
            cr=$(printf '\r')
            while IFS= read -r line; do
                test "$line" = "$cr" && break
            done
            status='200 OK'
            case "$port $method $path" in
                '18080 GET /ip6')
                    test "$scenario" = IPV6
                    event=source6; body='2001:db8::42' ;;
                '18081 GET /update?record=AAAA&domain=router.example.invalid&ip=2001:db8::42')
                    test "$scenario" = IPV6
                    event=callback6; body=mock-updated ;;
                '18080 GET /ip')
                    event=source; body='192.0.2.42'
                    if test "$scenario" = CHANGE && test -f client-active &&
                        test "$(grep -cx source events || :)" -ge 2; then
                        body='192.0.2.43'
                    fi ;;
                '18081 GET /update?record=A&domain=router.example.invalid&ip=192.0.2.43')
                    test "$scenario" = CHANGE
                    event=callback-new; body=mock-updated ;;
                '18081 GET /update?record=A&domain=router.example.invalid&ip=192.0.2.42')
                    event=callback; body=mock-updated
                    if test -f client-active; then
                        case "$scenario" in
                            ERROR) event=callback-error ;;
                            RECOVERY) grep -qx callback-error events || event=callback-error ;;
                        esac
                    fi
                    if test "$event" = callback-error; then
                        status='503 Service Unavailable'
                        body=mock-failed
                    fi ;;
                *) event=unexpected; body=error; status='400 Bad Request' ;;
            esac
            echo "$event" >> events
            printf 'HTTP/1.1 %s\r\nConnection: close\r\nContent-Length: %s\r\n\r\n%s' \
                "$status" "${#body}" "$body"
        } > "$fifo"
    done
}
serve 18080 &
source_pid=$!
serve 18081 &
callback_pid=$!

# Verify the fixtures independently, then discard these events.
source_addr=0100007F:46A0
if test "$scenario" = IPV6; then source_addr=00000000000000000000000001000000:46A0; fi
wait_ready() {
    for attempt in 1 2 3 4 5; do
        if awk -v src="$source_addr" '$4=="0A" && ($2==src || $2=="0100007F:46A1") {n++} END {exit n!=2}' /proc/net/tcp /proc/net/tcp6; then
            return 0
        fi
        sleep 0.1
    done
    echo "FAIL $scenario loopback listeners unavailable" >&2
    return 1
}
get() {
    wget -T 1 -qO - "http://127.0.0.1:$1"
}
wait_ready
if test "$scenario" = IPV6; then
    test "$(wget -T 1 -qO - 'http://[::1]:18080/ip6')" = '2001:db8::42'
    test "$(get '18081/update?record=AAAA&domain=router.example.invalid&ip=2001:db8::42')" = mock-updated
    test "$(cat events)" = "$(printf 'source6\ncallback6')"
else
    test "$(get 18080/ip)" = '192.0.2.42'
    test "$(get '18081/update?record=A&domain=router.example.invalid&ip=192.0.2.42')" = mock-updated
    test "$(cat events)" = "$(printf 'source\ncallback')"
fi
: > events
touch client-active
wait_ready
echo "PASS $scenario fixture self-test: local address source and callback"
if test "$scenario" != CONTROL; then
    grep -Eq '^127\.0\.0\.1[[:space:]]+alidns\.aliyuncs\.com$' /etc/hosts
fi

success='Successfully called Callback! Domain: router.example.invalid, IP: 192.0.2.42, Response body: mock-updated'
failure='Callback调用失败, 异常信息: Response body: mock-failed, Response status code: 503'
set -- -noweb -c /run/config.yaml
if test "$scenario" = RECOVERY || test "$scenario" = CHANGE; then set -- "$@" -f 2; fi
./ddns-go "$@" </dev/null > client.log 2>&1 &
client=$!
for sample in $(seq 1 33); do
    sleep 0.2
    test "$(readlink /proc/$client/exe)" = /run/ddns-go
    kill -0 "$source_pid" "$callback_pid"
    # 18080/18081 decimal are 46A0/46A1 in /proc/net/tcp.
    awk -v src="$source_addr" '$4=="0A" && $2!=src && $2!="0100007F:46A1" {exit 1}' /proc/net/tcp /proc/net/tcp6
    if test "$scenario" = CHANGE; then
        awk '/^VmRSS:/ {r=$2} /^VmHWM:/ {h=$2} /^Threads:/ {t=$2}
             END {if (!r || !h || !t) exit 1; print r,h,t}' /proc/$client/status >> sample.log
        if grep -Fq 'IP: 192.0.2.43, Response body: mock-updated' client.log; then break; fi
    elif test "$scenario" = RECOVERY; then
        if grep -Fq "$success" client.log; then break; fi
    elif grep -q '^callback' events && grep -q 'Callback' client.log; then
        break
    fi
done
kill -TERM "$client"
status=0
wait "$client" 2>/dev/null || status=$?
test "$status" = 143 || test "$status" = 0
kill -TERM "$source_pid" "$callback_pid"
wait "$source_pid" 2>/dev/null || :
wait "$callback_pid" 2>/dev/null || :
if grep -q 'Exception: yaml:' client.log; then
    echo 'FAIL upstream YAML parse error' >&2
    exit 1
fi
if grep -qx unexpected events; then
    echo 'FAIL unexpected loopback request' >&2
    exit 1
fi
case "$scenario" in
    CONTROL)
        test ! -s events
        grep -q 'Waiting for network connection: lookup alidns.aliyuncs.com' client.log
        grep -q 'Retry after 5s' client.log
        echo 'OBSERVED control: upstream connectivity check blocked. Zero IP or callback requests.' ;;
    SUCCESS)
        test "$(cat events)" = "$(printf 'source\ncallback')"
        grep -Fq "$success" client.log
        echo 'PASS client submitted GET A router.example.invalid 192.0.2.42, HTTP 200' ;;
    ERROR)
        test "$(cat events)" = "$(printf 'source\ncallback-error')"
        grep -Fq "$failure" client.log
        if grep -Fq 'Successfully called Callback!' client.log; then exit 1; fi
        echo 'PASS client reported failed callback with HTTP 503 and mock-failed' ;;
    IPV6)
        test "$(cat events)" = "$(printf 'source6\ncallback6')" || {
            echo 'FAIL unexpected IPv6 event sequence' >&2
            cat events >&2
            exit 1
        }
        grep -Fq 'Successfully called Callback! Domain: router.example.invalid, IP: 2001:db8::42, Response body: mock-updated' client.log
        echo 'PASS client submitted AAAA router.example.invalid 2001:db8::42, HTTP 200' ;;
    CHANGE)
        test "$(cat events)" = "$(printf 'source\ncallback\nsource\nsource\ncallback-new')" || {
            echo 'FAIL unexpected address-change event sequence' >&2
            cat events >&2
            exit 1
        }
        grep -Fq "$success" client.log
        grep -Fq 'IP: 192.0.2.43, Response body: mock-updated' client.log
        awk '{if($1>rss)rss=$1; if($2>hwm)hwm=$2; if($3>threads)threads=$3}
             END{print "PASS three reads, two updates, samples",NR,"max RSS KiB",rss,"HWM KiB",hwm,"max threads",threads}' sample.log ;;
    RECOVERY)
        test "$(cat events)" = "$(printf 'source\ncallback-error\nsource\ncallback')" || {
            echo 'FAIL expected two IP reads and callback responses 503 then 200' >&2
            exit 1
        }
        awk -v bad="$failure" -v good="$success" '
            index($0,bad) {failed=NR}
            index($0,good) {succeeded=NR}
            END {exit !(failed && succeeded>failed)}
        ' client.log
        echo "PASS same client retried HTTP 503 then 200 (-f 2), no extra TCP listeners in $sample samples" ;;
esac
"""


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path, help=ddns_runtime.ARCHIVE)
    parser.add_argument('checksums', type=Path, help='release checksums.txt')
    args = parser.parse_args()
    try:
        binary = ddns_runtime.executable(args.archive, args.checksums)
        for scenario in ('CONTROL', 'SUCCESS', 'ERROR', 'RECOVERY', 'CHANGE', 'IPV6'):
            probe = PROBE.replace('scenario=CONTROL', 'scenario=' + scenario, 1)
            ddns_runtime.run(binary, probe=probe, loopback_probe=scenario != 'CONTROL')
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        # CalledProcessError includes the entire shell harness. Keep diagnostics small.
        parser.error(type(exc).__name__)
