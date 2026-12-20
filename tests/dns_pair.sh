#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
test -f plugins/adguardhome/.local/upstream.tgz
test -f plugins/smartdns/.local/smartdns.tar.gz
exec docker run --rm --pull=never --platform linux/arm64 --network none \
  --user 65534:65534 --cap-drop ALL --security-opt=no-new-privileges \
  --read-only --memory=384m --memory-swap=384m --pids-limit=80 --cpus=1 \
  --sysctl net.ipv4.ip_unprivileged_port_start=0 \
  --tmpfs /tmp:rw,nosuid,nodev,exec,size=64m,mode=1777 \
  -v "$PWD/plugins/adguardhome/.local/upstream.tgz:/bundle.tar.gz:ro" \
  -v "$PWD/plugins/smartdns/.local/smartdns.tar.gz:/input.tar.gz:ro" \
  -v "$PWD/plugins/adguardhome/check.py:/test/guard.py:ro" \
  -v "$PWD/plugins/smartdns/prototype.py:/test/smart.py:ro" \
  -v "$PWD/tools/plugin_sdk.py:/test/plugin_sdk.py:ro" \
  -v "$PWD/tools/plugin_store.py:/test/plugin_store.py:ro" \
  -v "$PWD/tests/dns_pair.py:/test/dns_pair.py:ro" \
  gs7-58624:audit timeout -k 3s 90s python3 -B /test/dns_pair.py
