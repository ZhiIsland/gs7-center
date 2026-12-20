#!/bin/sh
# E3 preparatory test. No router, external network, host ports or capabilities.
set -eu
cd "$(dirname "$0")/.."
test -f plugins/smartdns/.local/smartdns.tar.gz
id=$(docker create --pull=never --platform linux/arm64 --network none --init \
  --user 65534:65534 --cap-drop ALL --security-opt=no-new-privileges \
  --read-only --memory=256m --memory-swap=256m --pids-limit=90 --cpus=2 \
  --tmpfs /tmp:rw,nosuid,nodev,exec,size=48m,mode=1777 \
  -v "$PWD/plugins/smartdns/.local/smartdns.tar.gz:/input.tar.gz:ro" \
  -v "$PWD/plugins/adguardhome/check.py:/test/guard.py:ro" \
  -v "$PWD/plugins/smartdns/prototype.py:/test/smart.py:ro" \
  -v "$PWD/tests/dns_identity.py:/test/dns_identity.py:ro" \
  -v "$PWD/tests/dns_pair.py:/test/dns_pair.py:ro" \
  -v "$PWD/tests/dns_filter.py:/test/dns_filter.py:ro" \
  -v "$PWD/tests/dns_dual.py:/test/dns_dual.py:ro" \
  -v "$PWD/tools/plugin_sdk.py:/test/plugin_sdk.py:ro" \
  -v "$PWD/tools/plugin_store.py:/test/plugin_store.py:ro" \
  gs7-58624:audit timeout -k 3s 75s python3 -Bu /test/dns_dual.py stock)
trap 'docker logs "$id" || true; docker rm -f "$id" >/dev/null' EXIT
trap 'exit 1' INT TERM HUP
docker start "$id" >/dev/null
docker exec --user 48733:48733 "$id" python3 -Bu /test/dns_dual.py cache &
cache=$!
docker exec --user 48734:48734 "$id" python3 -Bu /test/dns_dual.py filter &
filter=$!
wait "$filter"
wait "$cache"
test "$(docker wait "$id")" = 0
