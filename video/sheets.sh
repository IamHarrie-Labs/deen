#!/bin/sh
# Builds review contact sheets from video/build/stills (6 per sheet).
cd "$(dirname "$0")/build/stills" || exit 1
rm -f ../sheet*.jpg
set -- $(ls *.png | sort -n)
n=1
while [ $# -gt 0 ]; do
  ins=""; c=0; lbl=""
  for i in 1 2 3 4 5 6; do [ $# -gt 0 ] || break; ins="$ins -i $1"; lbl="$lbl[$c]"; c=$((c+1)); shift; done
  lay="0_0|w0_0|0_h0|w0_h0|0_h0+h0|w0_h0+h0"; lay=$(echo $lay | cut -d'|' -f1-$c)
  if [ $c -eq 1 ]; then ffmpeg -v error -y $ins -vf scale=960:-1 ../sheet$n.jpg; else ffmpeg -v error -y $ins -filter_complex "${lbl}xstack=inputs=$c:layout=$lay:fill=black,scale=1920:-1" ../sheet$n.jpg; fi
  n=$((n+1))
done
ls ../sheet*.jpg
