#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if (( $# > 1 )) || [[ -n "${1:-}" && "$1" != --source ]]; then
  echo 'Usage: bash tests/run.sh [--source]' >&2
  exit 2
fi
input=out
report=out
files=(state.js form_style.css images/New_ui/login_bg.png images/New_ui/icon_menues.png)
if [[ ${1:-} == --source ]]; then
  report=out/source-ui
  mkdir -p "$report"
  input=$(mktemp -d "$report/www.XXXXXX")
  trap 'rm -rf "$input"' EXIT
  files+=(Main_RouteStatus_Content.asp require/modules/menuTree.js index_style.css)
fi
docker volume inspect gs7-58624-validation >/dev/null
docker run --rm --network none -v gs7-58624-validation:/work:ro -w /work/src/asuswrt/release/src-mtk-7988_7990/router/aarch64-musl/target/www alpine:3.22 tar chf - "${files[@]}" | tar xf - -C "$input"
if [[ ${1:-} == --source ]]; then
  python3 src/integrate.py "$input"
  cp "$input/require/modules/menuTree.js" "$input/"
fi
sed -n '/^var getMenuCode = function()/,/^var getTabCode = function()/p' "$input/state.js" |sed '$d' > "$input/menu-renderer.js"
node tests/ui.cjs "$input" "$report" | tee "$report/test.log"
if [[ ${1:-} == --source ]]; then
  GS7_JOURNEY_WEB="$input" node tests/plugin_journey.cjs
fi
