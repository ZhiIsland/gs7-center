#!/bin/bash
set -eu
cd "$(dirname "$0")"
docker run --rm --platform linux/amd64 --network none --cap-drop=ALL --cpus=4 --memory=4g -v gs7-58624-validation:/work:ro -v "$PWD/src:/src:ro" -v "$PWD/out:/build" -w /work/src/asuswrt/release/src-mtk-7988_7990 -v "$PWD/tools/smart_service.c:/smart_service.c:ro" -v "$PWD/tools/smart_install.c:/smart_install.c:ro" -v "$PWD/tools/ddns_install.c:/ddns_install.c:ro" -v "$PWD/tools/volume_probe.c:/volume_probe.c:ro" -e STAGING_DIR=/opt/openwrt-gcc840_musl.aarch64 gs7-58624:deps bash /src/native.sh
