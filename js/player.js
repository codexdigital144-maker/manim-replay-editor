// player.js: plays a scene on a canvas, with voice and music. Knows nothing about Vim or editing keys.
// Other modules plug in through: player.edits (offsets/deletions it must respect), player.overlays (draw on top), player.onupdate (redraw hook).
import { totalTime } from './scene.js';

export const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];

export class Player {
  constructor(canvas) {
    this.cv = canvas; this.ctx = canvas.getContext('2d');
    this.D = null; this.imgs = {}; this.edits = null;
    this.overlays = []; this.onupdate = () => {};
    this.voice = null; this.music = null; this.rate = 1;
    this.T = 0; this.total = 0; this.playing = false; this.usingAudio = false; this.raf = 0; this.lastTs = 0;
    this.fi = 0; this.state = new Map(); this.order = []; this.cam = null;
  }

  // ---- loading
  setScene(D, imgs) {
    this.pause(); this.D = D; this.imgs = imgs; this.total = totalTime(D); this.T = 0; this.resetState(); this.render();
  }
  clearAudio() { for (const k of ['voice', 'music']) { if (this[k]) { this[k].pause(); URL.revokeObjectURL(this[k].src); this[k] = null; } } }
  setAudio(voiceFile, musicFile) {                  // replaces only the tracks given
    for (const [k, f] of [['voice', voiceFile], ['music', musicFile]]) {
      if (!f) continue; if (this[k]) { this[k].pause(); URL.revokeObjectURL(this[k].src); }
      this[k] = new Audio(URL.createObjectURL(f));
    }
  }
  get hasAudio() { return !!(this.voice || this.music); }
  get master() { return this.voice || this.music; }
  get audios() { return [this.voice, this.music].filter(Boolean); }

  // ---- state at a time: apply every recorded change up to that frame
  resetState() { this.fi = 0; this.state = new Map(); this.order = []; this.cam = null; }
  seek(t) {
    const idx = Math.max(0, Math.floor(t * this.D.meta.fps)), F = this.D.frames;
    if (this.fi > 0 && F[this.fi - 1].n > idx) this.resetState();
    while (this.fi < F.length && F[this.fi].n <= idx) {
      const f = F[this.fi];
      if (f.o) this.order = f.o;
      if (f.s) for (const k in f.s) this.applyChange(+k, f.s[k]);
      if (f.c) this.cam = f.c;
      this.fi++;
    }
  }
  // A recorded change holds only the fields that changed (versions 2 and 3), or the whole state (version 1).
  //   p  = new points as whole numbers (1/100 unit): the first pair, then each pair relative to the pair before
  //   d  = new points as whole numbers: the change from this object's previous points
  //   a  = [a,b,c,d,tx,ty]: the last full set of points moved/scaled/rotated by that transform
  //   ip = a picture's three corner points (version 3);  in versions 1 and 2, p holds plain decimal points
  applyChange(id, d) {
    let s = this.state.get(id); if (!s) { s = {}; this.state.set(id, s); }
    const v3 = this.D.version >= 3 && !d.img && !s.img;
    for (const k in d) { if (k !== 'a' && k !== 'd' && k !== 'ip' && !(v3 && k === 'p')) s[k] = d[k]; }
    if (d.ip) { s.p = d.ip; return; }
    if (v3 && d.p) {
      const q = d.p.slice(); for (let i = 2; i < q.length; i++) q[i] += q[i - 2];
      s.q = q; s.p = q.map((v) => v / 100); s.base = s.p;
    } else if (d.d) {
      const q = s.q.map((v, i) => v + d.d[i]); s.q = q; s.p = q.map((v) => v / 100); s.base = s.p;
    } else if (d.a) {
      const [a, b, c, e, tx, ty] = d.a, B = s.base, P = new Array(B.length);
      for (let i = 0; i < B.length; i += 2) { const x = B[i], y = B[i + 1]; P[i] = a * x + c * y + tx; P[i + 1] = b * x + e * y + ty; }
      s.p = P; s.q = P.map((v) => Math.floor(v * 100 + 0.5));
    } else if (d.p) s.base = d.p;          // versions 1 and 2
  }
  get sectionName() {
    const sec = [...(this.D.sections || [])].reverse().find((s) => s.t <= this.T + 1e-6);
    return sec && sec.name !== 'pad' ? sec.name : 'end';
  }
  nameOf(g) { return (this.D.names && this.D.names[g]) || ('object ' + g); }

  // ---- drawing
  view() {                                          // scene units <-> canvas pixels
    const W = this.cv.width, H = this.cv.height, cam = this.cam, cx = cam ? cam[0] : 0, cy = cam ? cam[1] : 0, fw = cam ? cam[2] : this.D.meta.fw, ppu = W / fw;
    return { W, H, ppu, X: (x) => W / 2 + (x - cx) * ppu, Y: (y) => H / 2 - (y - cy) * ppu, sx: (px) => (px - W / 2) / ppu + cx, sy: (py) => -(py - H / 2) / ppu + cy };
  }
  draw() {
    if (!this.D) return;
    const ctx = this.ctx, v = this.view(), { W, H, ppu } = v, lw = (w) => w * 0.01 * ppu, ed = this.edits;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = this.D.meta.bg || '#000000'; ctx.fillRect(0, 0, W, H);
    ctx.lineJoin = 'round'; ctx.lineCap = 'butt';
    for (const id of this.order) {
      const s = this.state.get(id); if (!s || ed.hidden.has(s.g) || ed.hiddenL.has(id)) continue;
      const o = ed.offs.get(s.g);
      ctx.save(); if (o) ctx.translate(o[0] * ppu, -o[1] * ppu);
      this.drawLeaf(s, v, lw); ctx.restore();
    }
    for (const fn of this.overlays) fn(ctx, v);
  }
  path(p, X, Y) {                                   // Manim's cubic Bezier points -> canvas path, split into sub-paths like Manim does
    const ctx = this.ctx, n = p.length / 2, eps = 2e-3;
    const eq = (i, j) => Math.abs(p[2 * i] - p[2 * j]) < eps && Math.abs(p[2 * i + 1] - p[2 * j + 1]) < eps;
    ctx.beginPath(); let start = 0;
    for (let k = 0; k + 3 < n; k += 4) {
      const last = (k + 4 >= n) || !eq(k + 3, k + 4);
      if (k === start) ctx.moveTo(X(p[2 * k]), Y(p[2 * k + 1]));
      ctx.bezierCurveTo(X(p[2 * k + 2]), Y(p[2 * k + 3]), X(p[2 * k + 4]), Y(p[2 * k + 5]), X(p[2 * k + 6]), Y(p[2 * k + 7]));
      if (last) { if (eq(start, k + 3)) ctx.closePath(); start = k + 4; }
    }
  }
  drawLeaf(s, v, lw) {
    const ctx = this.ctx, { X, Y, ppu } = v, rgba = (c) => 'rgba(' + Math.round(c[0] * 255) + ',' + Math.round(c[1] * 255) + ',' + Math.round(c[2] * 255) + ',' + c[3] + ')';
    if (s.img) {
      const im = this.imgs[s.img]; if (!im) return;
      const p = s.p, w = im.width, h = im.height, oo = this.edits.offs.get(s.g) || [0, 0];
      const ux = (p[2] - p[0]) / w, uy = (p[3] - p[1]) / w, vx = (p[4] - p[0]) / h, vy = (p[5] - p[1]) / h;
      ctx.save(); ctx.globalAlpha = s.op;
      ctx.setTransform(ux * ppu, -uy * ppu, vx * ppu, -vy * ppu, X(p[0] + oo[0]), Y(p[1] + oo[1]));   // image pixel space -> canvas
      ctx.drawImage(im, 0, 0); ctx.restore(); return;
    }
    this.path(s.p, X, Y);
    if (s.bw > 0 && s.bs[3] > 0) { ctx.strokeStyle = rgba(s.bs); ctx.lineWidth = lw(s.bw); ctx.stroke(); }     // background stroke, then fill, then stroke
    if (s.f[3] > 0) { ctx.fillStyle = rgba(s.f); ctx.fill(); }
    if (s.w > 0 && s.s[3] > 0) { ctx.strokeStyle = rgba(s.s); ctx.lineWidth = lw(s.w); ctx.stroke(); }
  }
  render() { if (!this.D) return; this.seek(this.T); this.draw(); this.onupdate(); }

  // ---- transport
  clamp(t) { return Math.min(this.total, Math.max(0, t)); }
  tick = (ts) => {
    if (!this.playing) return;
    const m = this.master;
    if (this.usingAudio && m && !m.paused) this.T = m.currentTime; else this.T += (ts - this.lastTs) / 1000 * this.rate;
    this.lastTs = ts;
    if (this.T >= this.total) { this.T = this.total; this.pause(); this.render(); return; }
    this.render(); this.raf = requestAnimationFrame(this.tick);
  };
  syncAudio() { for (const a of this.audios) { a.currentTime = this.T; a.playbackRate = this.rate; } }
  async playFrom(t) {
    cancelAnimationFrame(this.raf); this.T = this.clamp(t); this.syncAudio();
    try { await Promise.all(this.audios.map((a) => a.play())); this.usingAudio = this.hasAudio; } catch (e) { this.usingAudio = false; }
    this.playing = true; this.lastTs = performance.now(); this.raf = requestAnimationFrame(this.tick); this.onupdate();
  }
  pause() { this.playing = false; cancelAnimationFrame(this.raf); for (const a of this.audios) { try { a.pause(); } catch (e) {} } this.onupdate(); }
  toggle() { if (this.playing) this.pause(); else this.playFrom(this.T >= this.total - 0.05 ? 0 : this.T); }
  toTime(t) { this.T = this.clamp(t); if (this.playing) this.syncAudio(); this.render(); }
  jump(dt) { this.toTime(this.T + dt); }
  stepFrame(n) { if (this.playing) this.pause(); const fps = this.D.meta.fps; this.T = this.clamp((Math.round(this.T * fps) + n) / fps + 1e-4); this.render(); }
  setRate(r) { this.rate = r; for (const a of this.audios) a.playbackRate = r; this.onupdate(); }
  bump(d) { this.setRate(RATES[Math.min(RATES.length - 1, Math.max(0, RATES.indexOf(this.rate) + d))]); }
  setVolume(which, v) { if (this[which]) this[which].volume = v; }
  setMuted(which, m) { if (this[which]) this[which].muted = m; }
}
