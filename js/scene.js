// scene.js: turns dropped files into a scene (the recording) plus optional voice and music.
// A scene file is the .replay.json.gz (or plain .json) written by converter/replay_export.py.

const AUDIO_EXT = /\.(mp3|m4a|aac|wav|ogg|opus|flac)$/i;

async function readJson(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const gz = buf[0] === 0x1f && buf[1] === 0x8b;                       // gzip magic bytes
  if (!gz) return JSON.parse(new TextDecoder().decode(buf));
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(stream).text());
}

// Sorts the dropped files into: one scene, one edits file, voice and music audio.
export async function readFiles(files) {
  const out = { scene: null, sceneName: '', edits: null, voice: null, music: null };
  for (const f of files) {
    if (AUDIO_EXT.test(f.name)) {
      if (/music|bgm|song|score/i.test(f.name)) out.music = f; else if (!out.voice) out.voice = f; else if (!out.music) out.music = f;
      continue;
    }
    let j;
    try { j = await readJson(f); } catch (e) { throw new Error('Could not read "' + f.name + '": ' + e.message + ' (needs a recent Chrome or Edge)'); }
    if (j && Array.isArray(j.frames)) { out.scene = j; out.sceneName = f.name; }
    else if (j && (Array.isArray(j.edits) || Array.isArray(j.deleted))) out.edits = j;
    else throw new Error('"' + f.name + '" is not a scene file or an edits file.');
  }
  return out;
}

// Loads the images stored inside a scene (parchment, pictures) so the canvas can draw them.
export function loadImages(scene) {
  const imgs = {};
  return Promise.all(Object.entries(scene.images || {}).map(([h, b]) => new Promise((res) => {
    const im = new Image(); im.onload = () => { imgs[h] = im; res(); }; im.onerror = res; im.src = b.startsWith('data:') ? b : 'data:image/png;base64,' + b;
  }))).then(() => imgs);
}

export function totalTime(scene) {
  const pad = (scene.sections || []).find((s) => s.name === 'pad');
  if (pad) return pad.t;
  const last = scene.frames[scene.frames.length - 1];
  return last ? (last.n + (last.r || 1)) / scene.meta.fps : 0;
}
