// scene.js: turns dropped files into a scene (the recording) plus optional voice and music.
// A scene file is the .replay.json.gz (or plain .json) written by converter/replay_export.py.

// Opens a .zip (stored or deflated entries) into File objects, so one zip can carry the scene, voice and music.
async function unzip(file) {
  const buf = new Uint8Array(await file.arrayBuffer()), dv = new DataView(buf.buffer);
  let e = buf.length - 22; while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('"' + file.name + '" is not a zip file.');
  const n = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true), out = [];
  for (let i = 0; i < n; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('Damaged zip file.');
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nl)); p += 46 + nl + xl + cl;
    if (name.endsWith('/')) continue;
    const ds = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true), raw = buf.subarray(ds, ds + csize);
    let data = raw;
    if (method === 8) data = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    else if (method !== 0) throw new Error('Unsupported zip compression in "' + name + '".');
    out.push(new File([data], name.split('/').pop()));
  }
  return out;
}

const AUDIO_EXT = /\.(mp3|m4a|aac|wav|ogg|opus|flac)$/i;

async function readJson(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const gz = buf[0] === 0x1f && buf[1] === 0x8b;                       // gzip magic bytes
  if (!gz) return JSON.parse(new TextDecoder().decode(buf));
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(stream).text());
}

// Sorts the dropped files into: one scene, one edits file (zip files are opened first), voice and music audio.
export async function readFiles(files) {
  const all = [];
  for (const f of files) { if (/\.zip$/i.test(f.name)) all.push(...await unzip(f)); else all.push(f); }
  files = all;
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
