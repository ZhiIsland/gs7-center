#!/bin/sh
# Container-only P7 prototype. The fixture accepts exactly an empty YAML map.
set -eu
umask 077
cd /run
test "$(id -u)" = 65534
test -x ./ddns-go
config=/run/private/config.yaml

# Keep the same inode. The child also holds fd 9 if the supervisor dies.
exec 9>>/run/private/service.lock
flock -n 9 || exit 75
child=
stopping=0
restart=0
request_stop() {
    stopping=1
    if [ -n "$child" ] && [ -r "/proc/$child/status" ] &&
       awk -v owner="$$" '$1=="PPid:" && $2==owner {ok=1} END{exit !ok}' "/proc/$child/status"; then
        kill -TERM "$child" 2>/dev/null || :
    fi
}
trap request_stop TERM INT

while [ "$stopping" = 0 ]; do
    test "$(stat -c '%a:%u' private)" = 700:65534 || exit 78
    test "$(stat -c '%a:%u' "$config")" = 600:65534 || exit 78
    printf '{}\n' | cmp -s - "$config" || exit 78
    ./ddns-go -noweb -c "$config" </dev/null >/dev/null 2>&1 &
    child=$!
    if [ "$stopping" = 1 ]; then request_stop; fi
    result=0
    wait "$child" 2>/dev/null || result=$?
    if [ "$stopping" = 1 ]; then
        # A signal can interrupt wait before the actual child has exited.
        wait "$child" 2>/dev/null || :
        exit 0
    fi
    child=
    if [ "$restart" = 1 ]; then
        test "$result" != 0 || result=1
        exit "$result"
    fi
    restart=1
    sleep 0.5
done
