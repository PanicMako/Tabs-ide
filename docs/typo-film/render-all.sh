#!/bin/bash
# Renders the film in short parts, two at a time. Finished parts are kept, so it can be run again to resume.
cd "$(dirname "$0")"; END=77; STEP=4; SAMPLES=${SAMPLES:-48}; mkdir -p out/parts
frames(){ ffprobe -v error -count_packets -show_entries stream=nb_read_packets -of csv=p=0 "$1" 2>/dev/null; }
part(){ a=$1; b=$((a+STEP)); [ $b -gt $END ] && b=$END; n=$(printf %02d $a); f=out/parts/$n.mp4; want=$(((b-a)*60)); for try in 1 2 3 4; do [ "$(frames $f)" = "$want" ] && { echo "$n ok"; return 0; }; node render.mjs --from $a --to $b --fps 60 --samples $SAMPLES --workers 2 --crf 12 --name parts/$n.mp4 > out/parts/$n.log 2>&1; done; [ "$(frames $f)" = "$want" ] && echo "$n ok" || { echo "$n FAILED"; return 1; }; }
export -f part frames; export END STEP SAMPLES
seq 0 $STEP $((END-1)) | xargs -P 2 -I{} bash -c 'part {}' || exit 1
echo "all parts done"
