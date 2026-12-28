# Manim Replay Editor

A web page that plays back a Manim render as vector data, in sync with your voice and music, and lets you move or delete things with Vim keys.

Three separate parts:

| Part | File | Job |
| --- | --- | --- |
| Audio (Python) | `converter/replay_audio.py` | Builds a small voice file and music file that line up with the scene. |
| Converter (Python) | `converter/replay_export.py`, `converter/replay_pack.py` | Records what Manim draws while it renders, then shrinks it. Writes `<Scene>.replay.json.gz`. Put both files together. |
| Player (JS) | `js/player.js`, `js/scene.js`, `js/geometry.js` | Reads a scene file, draws it, plays audio in sync. |
| Vim editor (JS) | `js/vim.js`, `js/editmodel.js` | Keys, cursor, selection, move, delete, undo. Talks to the player through a small interface. |
| Glue | `js/main.js`, `index.html` | Page, buttons, drag and drop. |

## Use it

1. Put `converter/replay_export.py` and `converter/replay_pack.py` in your `my_modules` folder.
2. Add one line at the top of your script: `import replay_export` (or `from my_modules import replay_export`).
3. Render as usual: `manim -ql your_script.py YourScene`. You get `YourScene.replay.json.gz` next to where you ran the command.
   No script change? Run `python replay_export.py -ql your_script.py YourScene` instead.
4. Open the editor page and drop the scene file on it. Drop your voice and music audio too (made by `replay_audio.py`, or any files that start at time 0) (a file with "music" in its name is the music; any other audio is the voice). Audio must start at the same moment as the scene.
5. Edit with Vim keys. `:w` downloads an edits file. Drop it back later together with the scene to carry on.

To cut a long recording down: `python replay_export.py slice in.replay.json.gz out.replay.json.gz 12.4 38.0`

Everything runs in your browser. Nothing is uploaded.

## Keys

TIMELINE (default): `h` `l` ±1 s, `H` `L` ±5 s, counts like `10l`, Space play, `[` `]` speed, `0` `$` start/end, `,` `.` frames, `M` `V` mute music/voice.
`jk` (fast) enters NORMAL. In any other mode `jk` returns to TIMELINE.

NORMAL: the cursor sits on one glyph. `h j k l` move it, `w` `b` next/previous expression, `0` `$` line ends, `gg` top.
`v` visual (moves add glyphs), `viw` selects the equation, `viW` the expression, `V` the line.
`dd` deletes the equation, `dw` the expression, `x` one glyph. `m` MOVE mode (`h j k l`, `H J K L` bigger). `u` undo, `R` redo.
`:w` save edits, `:goto 12.5`, `:speed 1.5`, `:reset`.

## Known limits

- Gradient fills are drawn as their first colour.
- Effects that work per pixel (green-screen, wet reveal) are not replayed as shapes.
- Edits are saved as offsets and deletions. Applying them to a Python re-render is not built yet.
- Scene files are small on purpose: a full 6-minute 480p60 video is about 9 MB (30 fps, shapes stored as transforms, one picture per pixel effect, rounded to half a pixel). Pixel effects (reveals, green-screen) show one still picture.

## Host it (GitHub Pages)

Put this folder in a public repo. Settings, Pages, deploy from the `main` branch, root folder. The `.nojekyll` file is already here.
