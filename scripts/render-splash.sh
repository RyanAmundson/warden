#!/bin/sh
# Render the dashboard's splash with Blender and encode it into web/media/. Needs Blender, ffmpeg, and cwebp.
set -eu
root=$(git rev-parse --show-toplevel)
blender=${BLENDER:-/Applications/Blender.app/Contents/MacOS/Blender}
frames=${1:-$(mktemp -d "${TMPDIR:-/tmp}/warden-splash.XXXXXX")}
mkdir -p "$root/web/media"
"$blender" -b -P "$root/scripts/render-splash.py" -- "$root" "$frames"
last=$(ls "$frames" | grep '^[0-9]*\.png$' | tail -1)
ffmpeg -y -loglevel error -framerate 60 -i "$frames/%04d.png" -vf "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p" \
  -c:v libx264 -preset veryslow -crf 21 -colorspace bt709 -color_primaries bt709 -color_trc bt709 -movflags +faststart -an "$root/web/media/splash.mp4"
cwebp -quiet -q 82 "$frames/0000.png" -o "$root/web/media/splash-start.webp"
cwebp -quiet -q 86 "$frames/$last" -o "$root/web/media/splash-rest.webp"
echo "splash written to web/media; frames in $frames"
