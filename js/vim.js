// vim.js: Vim-style keys and mouse for the player. Works only through the Player and EditModel interfaces.
// Modes: TIMELINE (default: h l scrub time), NORMAL (cursor on one glyph), VISUAL (select), MOVE (nudge), COMMAND (:)
// jk quickly = TIMELINE -> NORMAL, and any other mode -> TIMELINE.
import { leafBoxes, boxes, ctr, partOf, equationOf, leavesOfParts, readOrder, pickAt, shownName } from './geometry.js';

const STEP = 0.1, BIG = 0.5;

export class Vim {
  constructor(P, em, els, hooks = {}) {
    this.P = P; this.em = em; this.els = els; this.hooks = hooks;           // hooks: { save() }
    this.mode = 'TIMELINE'; this.cur = 0; this.selSet = new Set(); this.pend = ''; this.countBuf = '';
    this.lastJ = 0; this.jSnap = null; this.modeBeforeCmd = 'TIMELINE'; this.drag = null;
    P.overlays.push((ctx, v) => this.drawOverlay(ctx, v));
    setInterval(() => { if (P.D && this.mode === 'NORMAL' && !P.playing) P.draw(); }, 500);     // cursor blink
    addEventListener('keydown', (e) => this.onKey(e));
    this.bindMouse(P.cv); this.bindCmd();
    this.bar();
  }
  get L() { return leafBoxes(this.P); }

  // ---- status bar
  say(m) { this.els.msg.textContent = m || ''; }
  cursorInfo() {
    const L = this.L, b = L.get(this.cur); if (!b) return 'no cursor';
    const g = b[4], mine = [...L].filter(([, v]) => v[4] === g).sort((x, y) => x[1][0] - y[1][0]).map(([id]) => id);
    return 'glyph ' + (mine.indexOf(this.cur) + 1) + '/' + mine.length + ' of ' + shownName(this.P, g);
  }
  bar() {
    this.els.mode.innerHTML = '<b>-- ' + this.mode + ' --</b>';
    const n = this.selSet.size;
    this.els.sel.textContent = this.P.D ? ((this.cur ? 'cursor: ' + this.cursorInfo() : 'no cursor') + (n ? '   selected: ' + n + ' glyph' + (n > 1 ? 's' : '') : '')) : 'no scene loaded';
    this.els.count.textContent = (this.countBuf || this.pend) ? 'keys: ' + this.countBuf + this.pend : '';
  }
  setMode(m) { this.mode = m; if (m === 'TIMELINE' || m === 'NORMAL') this.selSet.clear(); this.pend = ''; this.countBuf = ''; this.bar(); this.P.draw(); }
  reset() { this.cur = 0; this.selSet.clear(); this.pend = ''; this.countBuf = ''; this.mode = 'TIMELINE'; this.bar(); }   // new scene loaded

  // ---- cursor and selection drawn on the canvas
  drawOverlay(ctx, v) {
    if (this.mode === 'TIMELINE') return;
    const { X, Y } = v, L = this.L; ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (this.selSet.size) {                                 // selected glyphs as ONE path, so overlapping boxes do not get darker
      ctx.beginPath();
      for (const id of this.selSet) { const b = L.get(id); if (b) ctx.rect(X(b[0]) - 3, Y(b[3]) - 3, X(b[2]) - X(b[0]) + 6, Y(b[1]) - Y(b[3]) + 6); }
      ctx.fillStyle = 'rgba(255,214,0,0.40)'; ctx.fill();
    }
    const b = L.get(this.cur);
    if (b) {                                                // the cursor: a block on ONE glyph, like Vim's
      const blink = Math.floor(performance.now() / 500) % 2 === 0 || this.mode !== 'NORMAL';
      const x = X(b[0]) - 4, y = Y(b[3]) - 4, w = X(b[2]) - X(b[0]) + 8, h = Y(b[1]) - Y(b[3]) + 8;
      if (blink) { ctx.fillStyle = 'rgba(0,176,255,0.30)'; ctx.fillRect(x, y, w, h); }
      ctx.strokeStyle = '#00B0FF'; ctx.lineWidth = 2.5; ctx.strokeRect(x, y, w, h);
    }
    ctx.restore();
  }

  // ---- motions
  firstCursor() { const L = this.L; if (L.has(this.cur)) return; this.cur = readOrder(L)[0] || 0; }
  moveCursor(dir, n) {                                      // h j k l: glyph by glyph, by position on screen
    for (let k = 0; k < n; k++) {
      const L = this.L; if (!L.has(this.cur)) { this.firstCursor(); return; }
      const c0 = ctr(L.get(this.cur)); let best = 0, bs = 1e9;
      for (const [id, b] of L) {
        if (id === this.cur) continue; const c = ctr(b), dx = c[0] - c0[0], dy = c[1] - c0[1]; let ok, score;
        if (dir === 'l') { ok = dx > 0.03; score = dx + 4 * Math.abs(dy); }
        else if (dir === 'h') { ok = dx < -0.03; score = -dx + 4 * Math.abs(dy); }
        else if (dir === 'j') { ok = dy < -0.03; score = -dy + 4 * Math.abs(dx); }
        else { ok = dy > 0.03; score = dy + 4 * Math.abs(dx); }
        if (ok && score < bs) { bs = score; best = id; }
      }
      if (!best) return; this.cur = best; if (this.mode === 'VISUAL') this.selSet.add(this.cur);
    }
  }
  wordMove(d, n) {                                          // w / b: next / previous part, landing on its first glyph
    for (let k = 0; k < n; k++) {
      const L = this.L, B = boxes(this.P, L); if (!L.has(this.cur)) { this.firstCursor(); return; }
      const gs = [...B.keys()].sort((a, b) => (Math.round(B.get(b)[3] * 3) - Math.round(B.get(a)[3] * 3)) || (B.get(a)[0] - B.get(b)[0]));
      const i = gs.indexOf(partOf(this.P, this.cur)), g = gs[(i + d + gs.length) % gs.length];
      const mine = leavesOfParts([g], L).sort((x, y) => L.get(x)[0] - L.get(y)[0]);
      this.cur = mine[0]; if (this.mode === 'VISUAL') mine.forEach((id) => this.selSet.add(id));
    }
  }
  lineEdge(end) {                                           // 0 / $ : first / last glyph of the line
    const L = this.L; if (!L.has(this.cur)) return; const y0 = ctr(L.get(this.cur))[1];
    const row = [...L].filter(([, b]) => Math.abs(ctr(b)[1] - y0) < 0.4).sort((a, b) => a[1][0] - b[1][0]);
    if (row.length) this.cur = (end ? row[row.length - 1] : row[0])[0]; if (this.mode === 'VISUAL') this.selSet.add(this.cur);
  }

  // ---- edits
  moveTargets() { const gs = new Set(); if (this.selSet.size) this.selSet.forEach((id) => gs.add(partOf(this.P, id))); else if (this.cur) gs.add(partOf(this.P, this.cur)); return [...gs].filter(Boolean); }
  moveBy(dx, dy) { const t = this.moveTargets(); if (!t.length) { this.say('no object under the cursor'); return; } this.em.moveBy(t, dx, dy); this.P.draw(); }
  afterDelete(msg) { this.selSet.clear(); this.say(msg + ' (u to undo)'); this.cur = 0; this.firstCursor(); this.P.draw(); }
  deleteSelection() {                                       // whole parts where every glyph is selected, single glyphs otherwise
    const L = this.L, byG = new Map(); for (const [id, b] of L) { if (!byG.has(b[4])) byG.set(b[4], []); byG.get(b[4]).push(id); }
    const gs = [], ids = [];
    for (const [g, list] of byG) { const sel = list.filter((i) => this.selSet.has(i)); if (sel.length === list.length) gs.push(g); else ids.push(...sel); }
    const a = this.em.delGroups(gs), b = this.em.delLeaves(ids);
    if (a || b) this.afterDelete('deleted ' + (gs.length ? gs.length + ' part(s)' : '') + (gs.length && ids.length ? ' and ' : '') + (ids.length ? ids.length + ' glyph(s)' : ''));
  }

  // ---- mouse: click puts the cursor on a glyph, drag moves its part (snaps to 0.05)
  bindMouse(cv) {
    const pt = (e) => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height]; };
    cv.addEventListener('pointerdown', (e) => {
      if (!this.P.D) return; const [px, py] = pt(e), id = pickAt(this.P, px, py);
      if (id) { this.cur = id; this.selSet.clear(); if (this.mode === 'TIMELINE') this.mode = 'NORMAL'; }
      this.bar();
      if (id) { const g = partOf(this.P, id); this.drag = { g, px, py, from: [...(this.em.offs.get(g) || [0, 0])], ppu: this.P.view().ppu }; cv.setPointerCapture(e.pointerId); }
      this.P.draw();
    });
    cv.addEventListener('pointermove', (e) => {
      if (!this.drag) return; const [px, py] = pt(e), d = this.drag, snap = (n) => Math.round(n / 0.05) * 0.05;
      this.em.setOff(d.g, snap(d.from[0] + (px - d.px) / d.ppu), snap(d.from[1] - (py - d.py) / d.ppu)); this.P.draw();
    });
    cv.addEventListener('pointerup', () => {
      const d = this.drag; if (!d) return; this.drag = null;
      const to = this.em.offs.get(d.g) || [0, 0];
      if (Math.abs(to[0] - d.from[0]) > 1e-9 || Math.abs(to[1] - d.from[1]) > 1e-9) this.em.recordMove(d.g, d.from, [...to]); else this.em.onchange();
    });
  }

  // ---- command line
  openCmd() { this.modeBeforeCmd = this.mode; this.mode = 'COMMAND'; const c = this.els.cmd; c.style.display = 'block'; c.value = ''; c.focus(); this.bar(); }
  closeCmd() { const c = this.els.cmd; c.style.display = 'none'; c.blur(); this.mode = this.modeBeforeCmd; this.bar(); this.P.draw(); }
  runCmd(text) {
    const [w, ...a] = text.trim().replace(/^:/, '').split(/\s+/), P = this.P;
    if (w === 'w' || w === 'write') this.hooks.save && this.hooks.save();
    else if (w === 'goto' || w === 'go') { const t = parseFloat(a[0]); if (isFinite(t)) P.toTime(t); else this.say('usage: :goto 12.5'); }
    else if (w === 'speed') { const r = parseFloat(a[0]); if (r > 0 && r <= 4) P.setRate(r); else this.say('usage: :speed 1.5'); }
    else if (w === 'reset') { this.em.clear(); this.em.onchange(); P.draw(); this.say('all edits cleared'); }
    else if (w === 'help' || w === 'h') this.say('w save, goto N, speed X, reset; keys are listed under the video');
    else this.say('unknown command: ' + w);
  }
  bindCmd() {
    this.els.cmd.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { const v = this.els.cmd.value; this.closeCmd(); this.runCmd(v); e.preventDefault(); }
      else if (e.key === 'Escape') { this.closeCmd(); e.preventDefault(); }
      e.stopPropagation();
    });
  }

  // ---- keys
  globalKeys(k) {                                           // work in every mode
    const P = this.P;
    if (k === ' ') P.toggle();
    else if (k === 'ArrowLeft') P.jump(-1); else if (k === 'ArrowRight') P.jump(1);
    else if (k === 'ArrowUp') P.jump(5); else if (k === 'ArrowDown') P.jump(-5);
    else if (k === ',') P.stepFrame(-1); else if (k === '.') P.stepFrame(1);
    else if (k === '[') P.bump(-1); else if (k === ']') P.bump(1);
    else if (k === 'Home') P.toTime(0); else if (k === 'End') P.toTime(P.total);
    else if (k === ':') this.openCmd();
    else return false;
    return true;
  }
  mute(which) { const P = this.P, a = P[which]; if (!a) { this.say('no ' + which + ' loaded'); return; } P.setMuted(which, !a.muted); this.say(which + (a.muted ? ' muted' : ' on')); }
  onKey(e) {
    const P = this.P, em = this.em;
    if (!P.D || e.metaKey || e.altKey || this.mode === 'COMMAND') return;
    const tg = e.target && e.target.tagName; if (tg === 'SELECT') return; if (tg === 'INPUT' && e.key === ' ') return;
    const k = e.key;
    if (e.ctrlKey) { if (k === 'r' && this.mode !== 'TIMELINE') { em.redo(); P.draw(); e.preventDefault(); } return; }
    let used = true;
    if (this.mode === 'TIMELINE') {                                         // ---- default mode: the timeline
      this.countBuf += /^[1-9]$/.test(k) || (k === '0' && this.countBuf) ? k : '';
      if (/^[0-9]$/.test(k) && this.countBuf.endsWith(k) && (k !== '0' || this.countBuf.length > 1)) { this.bar(); e.preventDefault(); return; }
      const n = Math.max(1, parseInt(this.countBuf || '1', 10)); this.countBuf = '';
      if (k === 'Escape') { this.firstCursor(); this.setMode('NORMAL'); }
      else if (k === 'h') P.jump(-n); else if (k === 'l') P.jump(n);
      else if (k === 'H') P.jump(-5 * n); else if (k === 'L') P.jump(5 * n);
      else if (k === '0' || k === '^') P.toTime(0); else if (k === '$') P.toTime(P.total);
      else if (k === 'j') this.lastJ = performance.now();
      else if (k === 'k') { if (performance.now() - this.lastJ < 500) { this.lastJ = 0; this.firstCursor(); this.setMode('NORMAL'); } }   // j then k quickly = jk
      else if (k === 'p') P.toggle();
      else if (k === 'M') this.mute('music'); else if (k === 'V') this.mute('voice');
      else if (k === 'u') { em.undo(); P.draw(); } else if (!this.globalKeys(k)) used = false;
      this.bar(); if (used) e.preventDefault(); return;
    }
    // ---- NORMAL / VISUAL / MOVE.  jk = escape to TIMELINE: the j that came first is taken back, then we leave
    if (k === 'k' && this.lastJ && performance.now() - this.lastJ < 500 && this.jSnap) {
      const s = this.jSnap; this.cur = s.cur; this.selSet = new Set(s.sel); em.rollbackTo(s.ulen, s.redo);
      this.lastJ = 0; this.jSnap = null; this.setMode('TIMELINE'); e.preventDefault(); return;
    }
    if (k === 'j') { this.jSnap = { cur: this.cur, sel: new Set(this.selSet), ulen: em.undoSt.length, redo: [...em.redoSt] }; this.lastJ = performance.now(); }
    if (k === 'Escape') { if (this.mode === 'MOVE' || this.mode === 'VISUAL') this.setMode('NORMAL'); else if (this.pend || this.countBuf) { this.pend = ''; this.countBuf = ''; this.bar(); } else this.setMode('NORMAL'); e.preventDefault(); return; }
    if (this.pend === 'vi' || this.pend === 'di') {                          // text objects: iw = the whole equation, iW = just this part
      const p0 = this.pend; this.pend = '';
      if (k === 'w' || k === 'p' || k === 'W') {
        const L = this.L, g = partOf(P, this.cur), gs = (k === 'W') ? [g] : equationOf(P, g, boxes(P, L));
        if (p0 === 'di') { if (em.delGroups(gs)) this.afterDelete('deleted ' + (k === 'W' ? 'the part' : 'the whole equation (' + gs.length + ' parts)')); }
        else { this.selSet = new Set(leavesOfParts(gs, L)); this.mode = 'VISUAL'; this.say(k === 'W' ? 'selected this part' : 'selected the whole equation (' + gs.length + ' parts)'); }
      }
      this.bar(); P.draw(); e.preventDefault(); return;
    }
    if (/^[1-9]$/.test(k) || (k === '0' && this.countBuf)) { this.countBuf += k; this.bar(); e.preventDefault(); return; }
    const n = Math.max(1, parseInt(this.countBuf || '1', 10)); this.countBuf = '';
    if (this.mode === 'MOVE') {
      if (k === 'h') this.moveBy(-STEP * n, 0); else if (k === 'l') this.moveBy(STEP * n, 0);
      else if (k === 'k') this.moveBy(0, STEP * n); else if (k === 'j') this.moveBy(0, -STEP * n);
      else if (k === 'H') this.moveBy(-BIG * n, 0); else if (k === 'L') this.moveBy(BIG * n, 0);
      else if (k === 'K') this.moveBy(0, BIG * n); else if (k === 'J') this.moveBy(0, -BIG * n);
      else if (k === 'u') { em.undo(); } else if (k === 'R') { em.redo(); }
      else if (!this.globalKeys(k)) used = false;
      this.bar(); P.draw(); if (used) e.preventDefault(); return;
    }
    if (this.pend === 'd') {                                                 // d + motion
      this.pend = '';
      if (k === 'd') { const gs = equationOf(P, partOf(P, this.cur)); if (em.delGroups(gs)) this.afterDelete('deleted the whole equation (' + gs.length + ' parts)'); }   // dd = the equation
      else if (k === 'w') { if (em.delGroups([partOf(P, this.cur)])) this.afterDelete('deleted the part'); }                                                              // dw = this part
      else if (k === 'i') this.pend = 'di';
      this.bar(); P.draw(); e.preventDefault(); return;
    }
    if (this.pend === 'g') { this.pend = ''; if (k === 'g') { this.cur = readOrder(this.L)[0] || this.cur; if (this.mode === 'VISUAL') this.selSet.add(this.cur); } this.bar(); P.draw(); e.preventDefault(); return; }
    if (k === 'h' || k === 'j' || k === 'k' || k === 'l') this.moveCursor(k, n);
    else if (k === 'w' || k === 'Tab') this.wordMove(e.shiftKey ? -n : n, 1);
    else if (k === 'b') this.wordMove(-n, 1);
    else if (k === '0' || k === '^') this.lineEdge(false);
    else if (k === '$') this.lineEdge(true);
    else if (k === 'g') this.pend = 'g';
    else if (k === 'v') { if (this.mode === 'VISUAL') this.setMode('NORMAL'); else { this.mode = 'VISUAL'; this.selSet = new Set([this.cur]); } }
    else if (k === 'V') { const L = this.L; this.mode = 'VISUAL'; this.selSet = new Set(leavesOfParts(equationOf(P, partOf(P, this.cur), boxes(P, L)), L)); this.say('selected the whole line'); }
    else if (k === 'i') { if (this.mode === 'VISUAL') this.pend = 'vi'; else this.setMode('TIMELINE'); }
    else if (k === 't') this.setMode('TIMELINE');
    else if (k === 'm') { this.mode = 'MOVE'; this.say('MOVE: h j k l move the part (or the selection), Esc when done'); }
    else if (k === 'd') { if (this.mode === 'VISUAL') this.deleteSelection(); else this.pend = 'd'; }
    else if (k === 'x') { if (this.mode === 'VISUAL') this.deleteSelection(); else if (em.delLeaves([this.cur])) this.afterDelete('deleted the glyph'); }
    else if (k === 'u') em.undo(); else if (k === 'R') em.redo();
    else if (k === 'M') this.mute('music');
    else if (!this.globalKeys(k)) used = false;
    this.bar(); P.draw(); if (used) e.preventDefault();
  }
}
