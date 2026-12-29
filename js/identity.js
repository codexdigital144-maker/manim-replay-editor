// identity.js: what each object IS, so an edit can find it again after the script changed and was re-recorded.
// Every top-level object ("group") is described by
//   label    class name plus its text / LaTeX (as recorded)
//   section  the beat in which it first appears
//   occ      which one it is among the objects with that label created in that section (0, 1, 2 ...)
//   gocc     which one it is among ALL objects with that label (used only as a second chance)
// A glyph (one drawn piece) adds k = its position inside its object.
// The same description is computed by elements/my_modules/replay_edits.py when your script is rendered with the edits.

export function buildIdentity(D) {
  const fps = D.meta.fps, secs = (D.sections || []).slice().sort((a, b) => a.t - b.t);
  const secAt = (t) => { let n = ''; for (const s of secs) { if (s.t <= t + 1e-6) n = s.name; else break; } return n; };
  const first = new Map(), leaves = new Map();
  for (const f of D.frames) {
    const t = f.n / fps;
    for (const id in (f.s || {})) {
      const g = f.s[id].g; if (g === undefined || g === 0) continue;
      if (!first.has(g)) first.set(g, t);
      let L = leaves.get(g); if (!L) { L = []; leaves.set(g, L); }
      const n = +id; if (!L.includes(n)) L.push(n);
    }
  }
  const label = (g) => (D.names && D.names[g]) || 'object ' + g;
  const info = new Map(), byKey = new Map(), byLabel = new Map(), cnt = new Map();
  for (const g of [...first.keys()].sort((a, b) => a - b)) {
    const l = label(g), s = secAt(first.get(g)), k = l + '\u0001' + s, occ = cnt.get(k) || 0; cnt.set(k, occ + 1);
    let arr = byLabel.get(l); if (!arr) { arr = []; byLabel.set(l, arr); }
    info.set(g, { label: l, section: s, occ, gocc: arr.length }); arr.push(g); byKey.set(k + '\u0001' + occ, g);
  }
  for (const L of leaves.values()) L.sort((a, b) => a - b);
  const group = (g) => info.get(g) || null;
  const leaf = (id, g) => { const m = info.get(g); if (!m) return null; const k = (leaves.get(g) || []).indexOf(id); return k < 0 ? null : { ...m, k }; };
  const findGroup = (m) => {                              // exact description first, then same label at the same global position
    if (!m) return null;
    const exact = byKey.get(m.label + '\u0001' + (m.section || '') + '\u0001' + (m.occ || 0));
    if (exact !== undefined) return exact;
    const arr = byLabel.get(m.label); return arr && m.gocc !== undefined && arr[m.gocc] !== undefined ? arr[m.gocc] : null;
  };
  const findLeaf = (m) => { const g = findGroup(m); const L = g == null ? null : leaves.get(g); return L && L[m.k] !== undefined ? L[m.k] : null; };
  return { group, leaf, findGroup, findLeaf };
}
