# One typo.

A 77-second launch film for Tabs. A misspelled Download button is carried across five separate
windows, Tabs closes the gaps between them, and the fixed button becomes the real call to action.

| Time | Scene |
| --- | --- |
| 0:00 | One typo, five windows, lost focus |
| 0:10 | The windows join into one |
| 0:16 | Ask an agent, fix, test, preview, ship |
| 0:29 | The tools: Code, Agents, Dock, Git, Browser |
| 0:39 | Add your own: any website, any CLI |
| 0:45 | One tab for each project |
| 0:51 | Overmind: a lead agent, six branches, one merge |
| 0:58 | T3 Code: a remote machine, then T3 Code Mobile |
| 1:04 | The real window from the front, every project |
| 1:10 | End card |

## Files

- `film.js`: scene, camera and timing. Every frame is a pure function of time.
- `screens.js`: the app screens, drawn on canvas. They are a rebuild, not a recording.
- `tools.js`: the tool tour, each tool as a stack of panels, and the Project Tools form.
- `score.py`: writes the music and sound effects to `out/score.wav`.
- `render.mjs`: renders stills, contact sheets and video.

## Run

Serve this folder with any static server and open `index.html` to scrub the film live.

    python3 score.py
    node render.mjs --stills 12,38,45 --cols 3 --name check.jpg
    ./render-all.sh

`render-all.sh` renders 4-second parts into `out/parts`, retries any that fail and resumes if it is
run again. Delete `out/parts` after changing the film. Join the parts with ffmpeg's concat demuxer.

## Wording to keep

T3 Code is named in plain text only, without its logo, and always with "Unofficial and
experimental. Not affiliated with T3 Tools." T3 Tools' trademark policy asks for this.

The wallpaper in the Agents scene is painted in code. The wallpapers bundled with the app are not used.

## Alternative openings

`hooks.js` holds five other openings that replace the first 29.5 seconds. Each ends on the same picture as the tool tour, so the rest of the film follows unchanged.

| Opening | Length | Idea |
| --- | --- | --- |
| 1 `read-down` | 12 s | Terminal, Agents, Browser, Source control: line them up and the first letters say TABS |
| 2 `one-letter-away` | 12 s | Cmd Tab, over and over, until an "s" lands on the key |
| 3 `the-clipboard` | 12 s | Every question an agent asks lands on your head |
| 4 `dominoes` | 12 s | An idea knocks over bigger and bigger steps, once the gap is closed |
| 5 `before-tabs` | 14 s | 2001: a window for every link. Browsers got tabs, dev tools did not |

Open `index.html?hook=1` to preview one. `HOOK=1 python3 score.py` writes its music (`hook_score.py`), and `./render-openings.sh` renders all five as clips into `out/openings`.

## The final cut

`out/tabs-before-tabs.mp4` (61.5 s) is opening 5 followed by the shared film. To rebuild it: `HOOK=5 python3 score.py`, then `./render-final.sh`, then join `out/parts5/list.txt` with the mastered `out/score-5.wav`. Preview it with `index.html?hook=5`.

| Time | Scene |
| --- | --- |
| 0:00 | 2001: every link opens a window, then browsers get tabs |
| 0:07 | Dev tools never did. Until now |
| 0:14 | The tools: Code, Agents, Dock, Git, Browser |
| 0:24 | Add your own: any website, any CLI |
| 0:29 | One tab for each project |
| 0:35 | Overmind |
| 0:42 | T3 Code |
| 0:48 | The real window, every project |
| 0:55 | End card |
