#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
docker volume inspect gs7-58624-validation >/dev/null
docker run --rm --network none -v gs7-58624-validation:/work:ro -w /work/src/asuswrt/release/src-mtk-7988_7990/router/aarch64-musl/target/www alpine:3.22 tar cf - state.js form_style.css images/New_ui/login_bg.png images/New_ui/icon_menues.png | tar xf - -C out
sed -n '/^var getMenuCode = function()/,/^var getTabCode = function()/p' out/state.js |sed '$d' > out/menu-renderer.js
node tests/ui.cjs | tee out/test.log
