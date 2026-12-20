#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
# Native Linux exercise uses Alpine libraries. The default uses the target SDK.
opts=(--rm --init --user 65534:65534 --platform linux/arm64 --read-only --tmpfs /tmp:rw,noexec --network none --cap-drop=ALL
      -v "$PWD/docs/plugins:/packages:ro" -w /tmp)
if [[ $# == 1 && $1 == --native ]]; then
  if ! docker image inspect gs7-dev:arm64 >/dev/null 2>&1; then
    docker build --platform linux/arm64 -t gs7-dev:arm64 - < tests/arm.Dockerfile
  fi
  opts+=(--tmpfs /out:rw,exec,nosuid,nodev,size=16m,mode=0700,uid=65534,gid=65534 -v "$PWD/src:/src:ro" -v "$PWD/tests:/tests:ro" gs7-dev:arm64)
elif [[ $# == 0 ]]; then
  mkdir -p out
  docker volume inspect gs7-58624-validation >/dev/null
  docker run --rm --network none --platform linux/amd64 --cap-drop=ALL -v gs7-58624-validation:/work:ro -v "$PWD:/project" -w /project -e STAGING_DIR=/opt/openwrt-gcc840_musl.aarch64 gs7-58624:deps /opt/openwrt-gcc840_musl.aarch64/bin/aarch64-openwrt-linux-musl-gcc -static -Os -I/work/src/asuswrt/release/src-mtk-7988_7990/router/aarch64-musl/stage/usr/include -o out/test-api-arm64 tests/api.c /work/src/asuswrt/release/src-mtk-7988_7990/router/aarch64-musl/stage/usr/lib/libcrypto.a -ldl -pthread
  opts+=(-v "$PWD/out:/out:ro" alpine:3.22)
else
  echo 'Usage: bash tests/arm.sh [--native]' >&2
  exit 2
fi
docker run "${opts[@]}" sh -ec '
test "$(uname -m)" = aarch64
if [ -f /tests/api.c ]; then
  cc -Os -Wall -Werror /tests/api.c -lcrypto -o /out/test-api-arm64
fi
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
async_check(){
 start=$(/out/test-api-arm64 start:memcheck)
 token=$(echo "$start" | sed -n "s/.*\"jobId\":\"\\([0-9a-f]*\\)\".*/\\1/p")
 test "${#token}" -eq 32
 for i in $(seq 1 40); do
  reply=$(/out/test-api-arm64 "poll:memcheck:$token")
  if echo "$reply" | grep -q "\"jobState\":\"done\""; then
   echo "$reply" | grep -q "\"memory\":"
   return
  fi
  echo "$reply" | grep -q "\"jobState\":\"running\""
  sleep 0.1
 done
 return 1
}
async_check
result="$(/out/test-api-arm64 run:memcheck)"
echo "$result"
echo "$result" |grep -Eq "\"memory\":\\[[1-9][0-9]*,[0-9]+,[0-9]+,[0-9]+\\]"
printf X >>config/memcheck.sh
/out/test-api-arm64 run:memcheck |grep -q "\"ok\":false"
repair="$(printf "repair:memcheck\n"; cat /packages/memcheck.sh; printf .)"
/out/test-api-arm64 "${repair%.}X" |grep -q "\"ok\":false"
/out/test-api-arm64 status |grep -q "\"memcheck\":\"invalid\""
/out/test-api-arm64 "${repair%.}" |grep -q "\"memcheck\":\"installed\""
cmp /packages/memcheck.sh config/memcheck.sh
/out/test-api-arm64 run:memcheck |grep -q "\"memory\":"
upgrade="$(printf "upgrade:memcheck\n"; cat /packages/memcheck-1.1.sh; printf .)"
/out/test-api-arm64 "${upgrade%.}" |grep -q "\"memcheckVersion\":\"1.1\""
cmp /packages/memcheck-1.1.sh config/memcheck.sh
/out/test-api-arm64 run:memcheck |grep -q "\"memory\":"
async_check
/out/test-api-arm64 rollback:memcheck |grep -q "\"memcheckVersion\":\"1.0\""
cmp /packages/memcheck.sh config/memcheck.sh
/out/test-api-arm64 remove:memcheck |grep -q "\"memcheck\":\"absent\""
test ! -e config/memcheck.sh
echo "ARM64 PASS install, persistence, synchronous and async snapshots, corruption rejection, repair, upgrade, rerun, rollback, remove"
'
