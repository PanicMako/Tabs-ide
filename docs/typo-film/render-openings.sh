#!/bin/bash
# Preview clips of the alternative openings: each opening plus 4 s of the shared film, with sound. ./render-openings.sh [2 3 ...]
# One renderer at a time, in 4 s parts: two long renders side by side can crash the graphics process. Finished parts are kept, so it can resume.
cd "$(dirname "$0")"; O=out/openings; mkdir -p $O; SAMPLES=${SAMPLES:-24}; NAMES=(x read-down one-letter-away the-clipboard dominoes before-tabs); LEN=(0 16 16 16 16 18)
frames(){ ffprobe -v error -count_packets -select_streams v -show_entries stream=nb_read_packets -of csv=p=0 "$1" 2>/dev/null; }
for h in ${@:-1 2 3 4 5}; do e=${LEN[$h]}; f=$O/$h-${NAMES[$h]}.mp4; : > $O/.$h.txt
  for a in $(seq 0 4 $((e-1))); do b=$((a+4)); [ $b -gt $e ] && b=$e; p=.$h-$(printf %02d $a).mp4; want=$(((b-a)*60)); for try in 1 2 3 4; do [ "$(frames $O/$p)" = $want ] && break; node render.mjs --hook $h --from $a --to $b --fps 60 --samples $SAMPLES --workers 2 --crf 15 --name openings/$p > $O/.$h.log 2>&1 || echo "$h part $a: try $try failed"; done; [ "$(frames $O/$p)" = $want ] || { echo "$h part $a FAILED"; exit 1; }; echo "file '$p'" >> $O/.$h.txt; done
  g=$(ffmpeg -hide_banner -nostats -i out/score-$h.wav -af ebur128 -f null - 2>&1 | awk '/I:/{x=$2} END{printf "%.2f", -14-x}')
  ffmpeg -y -loglevel error -f concat -safe 0 -i $O/.$h.txt -t $e -i out/score-$h.wav -map 0:v -map 1:a -c:v copy -af "volume=${g}dB,alimiter=limit=0.8:level=false,afade=t=out:st=$((e-1)):d=1" -ar 48000 -c:a aac -b:a 256k -movflags +faststart $f && rm -f $O/.$h-*.mp4 $O/.$h.txt $O/.$h.log && echo "$h ok $(frames $f) frames"
done
