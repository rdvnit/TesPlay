#!/bin/sh
set -eu
dir="$(dirname "$0")/media/test"
mkdir -p "$dir"
for i in 1 2 3; do
  ffmpeg -loglevel error -y -f lavfi -i "testsrc2=size=1280x720:rate=30:duration=90" -f lavfi -i "sine=frequency=$((300 + i * 100)):duration=90" \
    -vf "hue=h=$((i * 90))" -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac -shortest -movflags +faststart "$dir/Episode $i.mp4"
done
echo "Test videos in $dir"
