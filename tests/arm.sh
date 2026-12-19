#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
docker volume inspect gs7-58624-validation >/dev/null
docker run --rm --network none --platform linux/amd64 --cap-drop=ALL -v gs7-58624-validation:/work:ro -v "$PWD:/project" -w /project -e STAGING_DIR=/opt/openwrt-gcc840_musl.aarch64 gs7-58624:deps /opt/openwrt-gcc840_musl.aarch64/bin/aarch64-openwrt-linux-musl-gcc -static -Os -o out/test-api-arm64 tests/api.c
docker run --rm --platform linux/arm64 --read-only --tmpfs /tmp:rw,noexec -v "$PWD/out:/out:ro" -w /tmp --network none --cap-drop=ALL alpine:3.22 sh -ec '
/out/test-api-arm64 status
echo
/out/test-api-arm64 off:storage |grep -q "\"storage\":0"
/out/test-api-arm64 status |grep -q "\"storage\":0"
/out/test-api-arm64 on:storage |grep -q "\"storage\":1"
/out/test-api-arm64 bad |grep -q "\"ok\":false"
echo "ARM64 PASS"
'
