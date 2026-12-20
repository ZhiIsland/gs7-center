#!/bin/sh
# Separate service identities in one fresh network namespace. No host ports or devices.
set -eu
cd "$(dirname "$0")/.."
test -f plugins/adguardhome/.local/upstream.tgz
test -f plugins/smartdns/.local/smartdns.tar.gz
id=$(docker create --pull=never --platform linux/arm64 --network none --init \
  --user 65534:65534 --cap-drop ALL --security-opt=no-new-privileges \
  --read-only --memory=384m --memory-swap=384m --pids-limit=80 --cpus=2 \
  --tmpfs /tmp:rw,nosuid,nodev,exec,size=96m,mode=1777 \
  -v "$PWD/plugins/adguardhome/.local/upstream.tgz:/bundle.tar.gz:ro" \
  -v "$PWD/plugins/smartdns/.local/smartdns.tar.gz:/input.tar.gz:ro" \
  -v "$PWD/plugins/adguardhome/check.py:/test/guard.py:ro" \
  -v "$PWD/plugins/smartdns/prototype.py:/test/smart.py:ro" \
  -v "$PWD/tests/dns_identity.py:/test/dns_identity.py:ro" \
  -v "$PWD/tools/plugin_sdk.py:/test/plugin_sdk.py:ro" \
  gs7-58624:audit timeout 75s python3 -B /test/dns_identity.py stock)
trap 'docker logs "$id" || true; docker rm -f "$id" >/dev/null' EXIT
trap 'exit 1' INT TERM HUP
docker start "$id" >/dev/null
docker exec --user 48733:48733 "$id" python3 -B /test/dns_identity.py smartdns &
cache=$!
docker exec --user 48734:48734 "$id" python3 -B /test/dns_identity.py adguardhome &
filter=$!
wait "$filter"
wait "$cache"
test "$(docker wait "$id")" = 0
