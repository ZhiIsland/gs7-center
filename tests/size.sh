#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
docker run --rm --network none --cpus=5 --memory=4g -v gs7-58624-validation:/work:ro -w /work/src/asuswrt/release/src-mtk-7988_7990/router/aarch64-musl gs7-58624:audit bash -ec '
unsquashfs -no-progress -processors 4 -d /tmp/base target.image >/dev/null
cd /tmp/base
for name in stock languages lite; do
 if [ "$name" = languages ]; then find www -maxdepth 1 -name "*.dict" ! -name EN.dict ! -name CN.dict ! -name TW.dict -delete; fi
 if [ "$name" = lite ]; then rm -f usr/sbin/ookla; rm -rf usr/lighttpd; fi
 mksquashfs . /tmp/$name -noappend -all-root -no-xattrs -nopad -comp xz -b 131072 -processors 5 -no-progress -quiet
 wc -c /tmp/$name
done
' |tee out/size.txt
