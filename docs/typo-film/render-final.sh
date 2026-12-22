#!/bin/bash
# The final cut: the 2001 opening (hooks.js, 5), then the shared film. Same 4 s parts as render-all.sh, one renderer at a time; finished parts are kept.
# REUSE=file.mp4 takes everything after 16.5 s from a finished "One typo." render (its 32 s mark), where the two films are identical.
cd "$(dirname "$0")"; O=out/parts5; mkdir -p $O; SAMPLES=${SAMPLES:-48}; ENDF=$([ -n "$REUSE" ] && echo 990 || echo 3690)
frames(){ ffprobe -v error -count_packets -select_streams v -show_entries stream=nb_read_packets -of csv=p=0 "$1" 2>/dev/null; }
: > $O/list.txt
for a in $(seq 0 240 $((ENDF-1))); do b=$((a+240)); [ $b -gt $ENDF ] && b=$ENDF; p=$(printf %04d $a).mp4; for try in 1 2 3 4; do [ "$(frames $O/$p)" = $((b-a)) ] && break; node render.mjs --hook 5 --from $(echo "scale=6;$a/60" | bc) --to $(echo "scale=6;$b/60" | bc) --fps 60 --samples $SAMPLES --workers 2 --crf 12 --name parts5/$p > $O/$p.log 2>&1; done; [ "$(frames $O/$p)" = $((b-a)) ] || { echo "$p FAILED"; exit 1; }; echo "file '$p'" >> $O/list.txt; echo "$p ok"; done
[ -n "$REUSE" ] && { ffmpeg -y -loglevel error -ss 32 -i "$REUSE" -map 0:v -c copy $O/rest.mp4; echo "rest $(frames $O/rest.mp4)"; echo "file 'rest.mp4'" >> $O/list.txt; }
echo "all parts done"
