// geometry.js: where things are on screen, in three sizes.
//   glyph    = one drawn piece (a letter, a bracket, a fraction bar)        -> the cursor sits on one of these
//   part     = one expression the script added as its own object (a "word") -> w / b, dw, viW
//   equation = the parts that sit together on one line                      -> viw, dd
// Pure functions of the player's current frame and the edits. No keys, no DOM.

export function visible(s) { return s.img ? true : (s.f[3] > 0.02 || (s.w > 0 && s.s[3] > 0.02)); }

export function leafBoxes(P) {                              // box of every glyph on screen now: id -> [x0,y0,x1,y1,part]
  const L = new Map(), ed = P.edits, fw = P.D.meta.fw;
  for (const id of P.order) {
    const s = P.state.get(id); if (!s || !s.g || ed.hidden.has(s.g) || ed.hiddenL.has(id) || !visible(s)) continue;
    const p = s.p, o = ed.offs.get(s.g) || [0, 0];
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (let i = 0; i < p.length; i += 2) { const x = p[i] + o[0], y = p[i + 1] + o[1]; if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; }
    if (s.img) { const x = p[2] + p[4] - p[0] + o[0], y = p[3] + p[5] - p[1] + o[1]; if (x > x1) x1 = x; if (y < y0) y0 = y; if (x1 - x0 > fw * 0.9) continue; }   // a full-screen picture is a background, not an object
    if (x1 - x0 < 1e-4 && y1 - y0 < 1e-4) continue;
    L.set(id, [x0, y0, x1, y1, s.g]);
  }
  return L;
}
export function boxes(P, L) {                               // box of every part: the union of its glyphs
  L = L || leafBoxes(P); const B = new Map();
  for (const b of L.values()) {
    const g = b[4]; let u = B.get(g); if (!u) { u = [1e9, 1e9, -1e9, -1e9]; B.set(g, u); }
    if (b[0] < u[0]) u[0] = b[0]; if (b[1] < u[1]) u[1] = b[1]; if (b[2] > u[2]) u[2] = b[2]; if (b[3] > u[3]) u[3] = b[3];
  }
  return B;
}
export const ctr = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
export const partOf = (P, id) => { const s = P.state.get(id); return s ? s.g : 0; };

export function equationOf(P, g, B) {                       // parts on the same line, close together
  B = B || boxes(P); if (!B.has(g)) return [g];
  const ids = [...B.keys()].sort((a, b) => B.get(a)[0] - B.get(b)[0]);
  const par = new Map(ids.map((i) => [i, i])); const find = (x) => { while (par.get(x) !== x) x = par.get(x); return x; };
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    const a = B.get(ids[i]), c = B.get(ids[j]);
    if (Math.abs((a[1] + a[3]) / 2 - (c[1] + c[3]) / 2) < 0.4 && c[0] - a[2] < 0.9) par.set(find(ids[j]), find(ids[i]));
  }
  const r = find(g); return ids.filter((i) => find(i) === r);
}
export function leavesOfParts(gs, L) { const set = new Set(gs), out = []; for (const [id, b] of L) if (set.has(b[4])) out.push(id); return out; }
export const readOrder = (L) => [...L.keys()].sort((a, b) => (Math.round(L.get(b)[3] * 3) - Math.round(L.get(a)[3] * 3)) || (L.get(a)[0] - L.get(b)[0]));

export function pickAt(P, px, py) {                         // the smallest glyph box under a canvas point
  const v = P.view(), x = v.sx(px), y = v.sy(py), L = leafBoxes(P); let best = 0, ba = 1e9;
  for (const [id, b] of L) if (x >= b[0] - 0.04 && x <= b[2] + 0.04 && y >= b[1] - 0.04 && y <= b[3] + 0.04) { const a = (b[2] - b[0] + 0.1) * (b[3] - b[1] + 0.1); if (a < ba) { ba = a; best = id; } }
  return best;
}
export function shownName(P, g) {                           // plain groups get their place on screen added
  const n = P.nameOf(g);
  if (!/^(Group|VGroup|Card|MathTexPart|StyledMathTex|ImageMobject)$/.test(n)) return n;
  const b = boxes(P).get(g); if (!b) return n;
  const c = ctr(b), v = c[1] > 1.5 ? 'top' : c[1] < -1.5 ? 'bottom' : 'middle', h = c[0] < -2.5 ? 'left' : c[0] > 2.5 ? 'right' : 'centre';
  return n + ' (' + v + ' ' + h + ')';
}
