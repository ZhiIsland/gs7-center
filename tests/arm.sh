#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
docker volume inspect gs7-58624-validation >/dev/null
docker run --rm --network none --platform linux/amd64 --cap-drop=ALL -v gs7-58624-validation:/work:ro -v "$PWD:/project" -w /project -e STAGING_DIR=/opt/openwrt-gcc840_musl.aarch64 gs7-58624:deps /opt/openwrt-gcc840_musl.aarch64/bin/aarch64-openwrt-linux-musl-gcc -static -Os -I/work/src/asuswrt/release/src-mtk-7988_7990/router/aarch64-musl/stage/usr/include -o out/test-api-arm64 tests/api.c /work/src/asuswrt/release/src-mtk-7988_7990/router/aarch64-musl/stage/usr/lib/libcrypto.a -ldl -pthread
docker run --rm --platform linux/arm64 --read-only --tmpfs /tmp:rw,noexec -v "$PWD/docs/plugins:/packages:ro" -v "$PWD/out:/out:ro" -w /tmp --network none --cap-drop=ALL alpine:3.22 sh -ec '
/out/test-api-arm64 status
echo
/out/test-api-arm64 off:storage |grep -q "\"storage\":0"
/out/test-api-arm64 status |grep -q "\"storage\":0"
/out/test-api-arm64 on:storage |grep -q "\"storage\":1"
/out/test-api-arm64 bad |grep -q "\"ok\":false"
body="$(printf "install:memcheck\\n"; cat /packages/memcheck.sh; printf .)"
/out/test-api-arm64 "${body%.}" |grep -q "\"memcheck\":\"installed\""
cmp /packages/memcheck.sh config/memcheck.sh
/out/test-api-arm64 status |grep -q "\"memcheck\":\"installed\""
result="$(/out/test-api-arm64 run:memcheck)"
echo "$result"
echo "$result" |grep -Eq "\"memory\":\\[[1-9][0-9]*,[0-9]+,[0-9]+,[0-9]+\\]"
printf X >>config/memcheck.sh
/out/test-api-arm64 run:memcheck |grep -q "\"ok\":false"
/out/test-api-arm64 remove:memcheck |grep -q "\"memcheck\":\"absent\""
test ! -e config/memcheck.sh
echo "ARM64 PASS install, persistence, real memory snapshot, corruption rejection, remove"
'
