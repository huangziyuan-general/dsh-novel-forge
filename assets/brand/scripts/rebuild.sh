#!/bin/bash
# 从附件位图重建矢量 Logo：取掩码 -> potrace 描边 -> 重组四版 SVG
set -e
cd "$(dirname "$0")/.."
SVG=svg
POTRACE="${POTRACE:-$(command -v potrace || true)}"
if [ -z "$POTRACE" ]; then
    echo "potrace not found (install potrace or set POTRACE=/path/to/potrace)" >&2
    exit 1
fi

python3 scripts/prepare_masks.py
"$POTRACE" "$SVG/_src/dark.pbm"   -s -t 8 -a 1.2 -O 0.25 -o "$SVG/_src/dark.svg"
"$POTRACE" "$SVG/_src/orange.pbm" -s -t 8 -a 1.2 -O 0.25 -o "$SVG/_src/orange.svg"
python3 scripts/build_repro.py
echo "rebuild done"
