#!/bin/sh
# Mixes voice + music (music ducks under the voice) and muxes with the rendered frames.
# Output: video/deen-demo.mp4
cd "$(dirname "$0")/build" || exit 1
ffmpeg -v error -y -i frames.mp4 -i voice.wav -i music.wav -filter_complex "\
[1:a]aformat=sample_rates=48000:channel_layouts=stereo,highpass=f=80,acompressor=threshold=-20dB:ratio=3:attack=5:release=80,volume=1.6,asplit=2[v][key];\
[2:a]aformat=sample_rates=48000:channel_layouts=stereo,volume=-14dB[m];\
[m][key]sidechaincompress=threshold=0.02:ratio=5:attack=15:release=400[duck];\
[v][duck]amix=inputs=2:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11[a]" \
-map 0:v -map "[a]" -c:v copy -c:a aac -b:a 256k -movflags +faststart ../deen-demo.mp4
ls -la ../deen-demo.mp4
