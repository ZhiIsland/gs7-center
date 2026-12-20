#!/bin/sh
# P7-14. Mount only the approved local archive and the test script.
set -eu
if [ "$#" -ne 1 ] || [ ! -f "$1" ]; then
    echo 'Usage: sh check.sh /path/to/AdGuardHome_linux_arm64.tar.gz' >&2
    exit 2
fi
archive=$(cd "$(dirname "$1")" && pwd -P)/$(basename "$1")
cd "$(dirname "$0")"
exec docker run --rm --pull=never --platform linux/arm64 --network none \
    --user 65534:65534 --cap-drop ALL --security-opt=no-new-privileges \
    --read-only --memory=256m --memory-swap=256m --pids-limit=80 --cpus=1 \
    --sysctl net.ipv4.ip_unprivileged_port_start=0 \
    --tmpfs /tmp:rw,nosuid,nodev,exec,size=64m,mode=1777 \
    -v "$archive:/bundle.tar.gz:ro" -v "$PWD/check.py:/check.py:ro" \
    gs7-58624:audit python3 -B /check.py
