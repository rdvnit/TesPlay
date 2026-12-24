`two-audio.m4a` is a generated 0.2-second MP4 audio container with two silent AAC tracks, labelled English and Dutch. It contains no third-party media. It verifies actual container track discovery and validated file track selection without audio/video decoders.

Generated with FFmpeg using two `anullsrc=r=48000:cl=stereo` inputs, `-t 0.2 -map 0:a -map 1:a -c:a aac -metadata:s:a:0 language=eng -metadata:s:a:1 language=nld -movflags +faststart`.

`youtube-formats.json` is a trimmed yt-dlp 2026.10.26 format list (selected fields only) for a public video with 23 dubbed soundtracks. Stream URLs are replaced with fixture addresses; `140-drc` is a DRC copy of the original soundtrack added in yt-dlp's naming. It verifies YouTube stream selection without network access.
