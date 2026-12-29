// main.js: glue. Connects the modules to the page and handles dropped files.
import { readFiles, loadImages } from './scene.js';
import { Player } from './player.js';
import { EditModel } from './editmodel.js';
import { Vim } from './vim.js';
import { partOf } from './geometry.js';
import { buildIdentity } from './identity.js';

const $ = (id) => document.getElementById(id);
const P = new Player($('cv')), em = new EditModel(); P.edits = em;
const vim = new Vim(P, em, { mode: $('vmode'), sel: $('vsel'), count: $('vcount'), msg: $('vmsg'), cmd: $('cmd') }, { save: saveEdits });
const status = (m) => { $('status').textContent = m; };
const CONTROLS = ['go', 'start', 'back5', 'back1', 'fwd1', 'fwd5', 'fprev', 'fnext'];

// ---- page updates after any playback change
P.onupdate = () => {
  if (!P.D) return;
  $('clock').textContent = P.T.toFixed(1) + ' / ' + P.total.toFixed(1) + ' s';
  $('scrub').value = P.total ? Math.round(P.T / P.total * 1000) : 0;
  $('go').textContent = P.playing ? 'Pause' : (P.T > 0.05 && P.T < P.total - 0.05 ? 'Resume' : (P.hasAudio ? 'Play with sound' : 'Play'));
  $('speed').value = String(P.rate);
  status((P.playing ? 'Playing' + (P.usingAudio ? ' with sound' : ' (no sound)') : 'Paused') + ': ' + P.sectionName + (P.rate !== 1 ? '  (' + P.rate + 'x)' : ''));
  vim.bar();
};

// ---- edits panel
let ident = null;      // what each object is (see identity.js): edits are saved with it and found again by it
const editsJson = () => Object.assign(em.toJSON((g) => P.nameOf(g), (id) => partOf(P, id), ident), { scene: sceneName });
function loadEdits(j, how) {
  const miss = em.load(j, ident); P.draw();
  vim.say((how || 'edits loaded') + (miss.length ? ': ' + miss.length + ' could not be matched to an object (kept in the file): ' + [...new Set(miss)].slice(0, 4).join(', ') : ''));
}
em.onchange = () => { $('editlog').textContent = em.empty ? 'No edits yet. jk for NORMAL mode, move the cursor with h j k l, m to move a part, dd to delete an equation.' : JSON.stringify(editsJson(), null, 2); };
function saveEdits() {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(editsJson(), null, 2)], { type: 'application/json' }));
  a.download = (sceneName || 'scene') + '_edits.json'; a.click(); vim.say('edits file downloaded');
}

// ---- autosave: edits are kept in this browser every few seconds, so a closed tab or a power cut loses nothing
let saveKey = '', dirty = false;
const prevChange = em.onchange;
em.onchange = () => { prevChange(); dirty = true; };
function autosave() {
  if (!P.D || !saveKey || !dirty) return;
  try {
    if (em.empty) localStorage.removeItem(saveKey);
    else localStorage.setItem(saveKey, JSON.stringify({ edits: editsJson(), t: P.T, saved: Date.now() }));
    dirty = false; $('autosaved').textContent = 'autosaved ' + new Date().toLocaleTimeString();
  } catch (e) { $('autosaved').textContent = 'autosave failed (browser storage full or blocked): use Save edits'; }
}
// ---- GitHub sync: the same draft is committed to a folder of your repo (needs a fine-grained token, see the panel below)
const GH = { get token() { return localStorage.getItem('mre:gh:token') || ''; }, get repo() { return localStorage.getItem('mre:gh:repo') || 'codexdigital144-maker/manimations'; },
             get dir() { return (localStorage.getItem('mre:gh:dir') || 'replay-edits').replace(/^\/+|\/+$/g, ''); } };
const ghUrl = () => 'https://api.github.com/repos/' + GH.repo + '/contents/' + GH.dir + '/' + encodeURIComponent(sceneName) + '.edits.json';
const ghHead = () => ({ Authorization: 'Bearer ' + GH.token, Accept: 'application/vnd.github+json' });
const b64 = (t) => btoa(unescape(encodeURIComponent(t))), unb64 = (t) => decodeURIComponent(escape(atob(t.replace(/\n/g, ''))));
let ghSha = null, ghDirty = false, ghBusy = false;
const ghSay = (m) => { $('ghstatus').textContent = m; };
async function ghPull() {
  if (!GH.token || !sceneName) return null;
  try {
    const r = await fetch(ghUrl(), { headers: ghHead(), cache: 'no-store' });
    if (r.status === 404) { ghSha = null; return null; }
    if (!r.ok) { ghSay('GitHub: ' + r.status + ' (check token, repo and folder)'); return null; }
    const j = await r.json(); ghSha = j.sha; return JSON.parse(unb64(j.content));
  } catch (e) { ghSay('GitHub: offline, using the local draft'); return null; }
}
async function ghPush(force) {
  if (!GH.token || !P.D || !sceneName || ghBusy || (!ghDirty && !force)) return;
  ghBusy = true;
  try {
    const body = JSON.stringify({ edits: editsJson(), t: P.T, saved: Date.now() }, null, 1);
    for (let k = 0; k < 2; k++) {
      const r = await fetch(ghUrl(), { method: 'PUT', headers: ghHead(),
        body: JSON.stringify({ message: 'edits: ' + sceneName, content: b64(body), sha: ghSha || undefined }) });
      if (r.ok) { ghSha = (await r.json()).content.sha; ghDirty = false; ghSay('saved to GitHub ' + new Date().toLocaleTimeString()); break; }
      if (r.status === 409 || r.status === 422) { await ghPull(); continue; }      // file changed elsewhere: take its sha and retry
      ghSay('GitHub save failed: ' + r.status + (r.status === 401 || r.status === 403 || r.status === 404 ? ' (token needs Contents: read and write on ' + GH.repo + ')' : '')); break;
    }
  } catch (e) { ghSay('GitHub save failed (offline?), will retry'); }
  ghBusy = false;
}
const prevChange2 = em.onchange; em.onchange = () => { prevChange2(); ghDirty = true; };
setInterval(() => ghPush(false), 60000);                    // at most one commit a minute, only when something changed
addEventListener('pagehide', () => ghPush(false));
$('ghsave').onclick = () => {
  localStorage.setItem('mre:gh:token', $('ghtoken').value.trim() || GH.token); localStorage.setItem('mre:gh:repo', $('ghrepo').value.trim() || GH.repo);
  localStorage.setItem('mre:gh:dir', $('ghdir').value.trim() || GH.dir); $('ghtoken').value = ''; ghSay('settings saved'); ghPush(true);
};
$('ghnow').onclick = () => ghPush(true);
$('ghrepo').value = GH.repo; $('ghdir').value = GH.dir; if (GH.token) ghSay('GitHub sync is on (' + GH.repo + '/' + GH.dir + ')');

async function restoreDraft() {
  let local = null;
  try { const raw = localStorage.getItem(saveKey); if (raw) local = JSON.parse(raw); } catch (e) { /* ignore */ }
  const remote = await ghPull();
  const d = [local, remote].filter(Boolean).sort((a, b) => b.saved - a.saved)[0]; if (!d) return false;
  try { loadEdits(d.edits, 'restored your ' + (d === remote ? 'GitHub' : 'autosaved') + ' edits from ' + new Date(d.saved).toLocaleString()); if (d.t > 0) P.toTime(Math.min(d.t, P.total)); } catch (e) { return false; }
  return true;
}
setInterval(autosave, 5000);
addEventListener('pagehide', autosave);
document.addEventListener('visibilitychange', () => { if (document.hidden) autosave(); });
$('savebtn').onclick = saveEdits;
$('copybtn').onclick = async () => { try { await navigator.clipboard.writeText(JSON.stringify(editsJson(), null, 2)); vim.say('edits copied'); } catch (e) { vim.say('select the text and copy it'); } };

// ---- transport buttons and sliders
$('go').onclick = () => P.toggle(); $('start').onclick = () => P.toTime(0);
$('back5').onclick = () => P.jump(-5); $('back1').onclick = () => P.jump(-1); $('fwd1').onclick = () => P.jump(1); $('fwd5').onclick = () => P.jump(5);
$('fprev').onclick = () => P.stepFrame(-1); $('fnext').onclick = () => P.stepFrame(1);
$('speed').onchange = (e) => P.setRate(+e.target.value);
$('vv').oninput = (e) => P.setVolume('voice', +e.target.value);
$('mv').oninput = (e) => P.setVolume('music', +e.target.value);
$('scrub').oninput = (e) => P.toTime((+e.target.value / 1000) * P.total);

// ---- loading files (drop them anywhere on the page, or use the button)
let sceneName = '';
async function openFiles(files) {
  files = [...files]; if (!files.length) return;
  status('Reading ' + files.length + ' file(s)...');
  try {
    const got = await readFiles(files);
    if (got.scene) {
      const imgs = await loadImages(got.scene);
      em.clear(); P.setScene(got.scene, imgs); vim.reset(); ident = buildIdentity(P.D);
      sceneName = got.sceneName.replace(/\.(json|gz|replay)+/gi, '');
      P.clearAudio(); P.setAudio(got.voice, got.music);
      saveKey = 'mre:' + sceneName + ':' + got.scene.frames.length + ':' + P.total.toFixed(2); dirty = false;
      ghSha = null; if (!got.edits) await restoreDraft();
      CONTROLS.forEach((i) => { $(i).disabled = false; }); $('drop').classList.add('loaded');
      $('sceneinfo').textContent = got.sceneName + ': ' + got.scene.frames.length + ' frame records, ' + P.total.toFixed(1) + ' s, ' + (got.voice ? 'voice' : 'no voice') + ', ' + (got.music ? 'music' : 'no music');
    } else if (got.voice || got.music) {
      if (!P.D) throw new Error('Drop the scene file (.replay.json.gz) first, or together with the audio.');
      P.setAudio(got.voice, got.music); $('sceneinfo').textContent += ' (audio updated)';
    }
    if (got.edits) { if (!P.D) throw new Error('Drop the scene file together with the edits file.'); loadEdits(got.edits); }
    if (P.D) { P.render(); em.onchange(); }
  } catch (e) { status(e.message); console.error(e); }
}
$('pick').onchange = (e) => { openFiles(e.target.files); e.target.value = ''; };
$('pickbtn').onclick = () => $('pick').click();
let depth = 0;
addEventListener('dragenter', (e) => { e.preventDefault(); depth++; document.body.classList.add('dragging'); });
addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; document.body.classList.remove('dragging'); } });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => { e.preventDefault(); depth = 0; document.body.classList.remove('dragging'); openFiles(e.dataTransfer.files); });

window.__app = { P, em, vim, openFiles, get ident() { return ident; } };      // handy for testing in the console
