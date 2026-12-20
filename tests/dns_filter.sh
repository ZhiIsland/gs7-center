#!/bin/sh
# E1a. No network, host ports, router files or upstream downloads.
set -eu
cd "$(dirname "$0")/.."
test -f plugins/smartdns/.local/smartdns.tar.gz
exec docker run --rm --pull=never --platform linux/arm64 --network none \
  --user 65534:65534 --cap-drop ALL --security-opt=no-new-privileges \
  --read-only --memory=128m --memory-swap=128m --pids-limit=48 --cpus=1 \
  --tmpfs /tmp:rw,nosuid,nodev,exec,size=24m,mode=1777 \
  -v "$PWD/plugins/smartdns/.local/smartdns.tar.gz:/input.tar.gz:ro" \
  -v "$PWD/plugins/smartdns/prototype.py:/test/smart.py:ro" \
  -v "$PWD/plugins/adguardhome/check.py:/test/guard.py:ro" \
  -v "$PWD/tests/dns_filter.py:/test/dns_filter.py:ro" \
  gs7-58624:audit timeout -k 3s 45s python3 -B /test/dns_filter.py
