// editmodel.js: what the user changed. Offsets and deletions only; the recording itself is never touched.
// Undo and redo live here too. Nothing in this file knows about keys or drawing.

const r3 = (n) => Math.round(n * 1000) / 1000;

export class EditModel {
  constructor() { this.clear(); this.onchange = () => {}; }
  clear() { this.pending = { edits: [], deleted: [], deleted_glyphs: [] }; this.offs = new Map(); this.hidden = new Set(); this.hiddenL = new Set(); this.undoSt = []; this.redoSt = []; }
  get empty() { const P = this.pending; return !this.offs.size && !this.hidden.size && !this.hiddenL.size && !P.edits.length && !P.deleted.length && !P.deleted_glyphs.length; }

  setOff(g, dx, dy) { if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) this.offs.delete(g); else this.offs.set(g, [r3(dx), r3(dy)]); }
  moveBy(groups, dx, dy) {
    const entries = groups.map((g) => { const from = [...(this.offs.get(g) || [0, 0])]; return { g, from, to: [from[0] + dx, from[1] + dy] }; });
    for (const e of entries) this.setOff(e.g, e.to[0], e.to[1]);
    this.undoSt.push({ type: 'move', entries }); this.redoSt = []; this.onchange();
  }
  recordMove(g, from, to) { this.undoSt.push({ type: 'move', entries: [{ g, from, to }] }); this.redoSt = []; this.onchange(); }
  delGroups(gs) {
    gs = gs.filter((g) => !this.hidden.has(g)); if (!gs.length) return false;
    gs.forEach((g) => this.hidden.add(g)); this.undoSt.push({ type: 'del', gs }); this.redoSt = []; this.onchange(); return true;
  }
  delLeaves(ids) {
    ids = ids.filter((i) => !this.hiddenL.has(i)); if (!ids.length) return false;
    ids.forEach((i) => this.hiddenL.add(i)); this.undoSt.push({ type: 'delL', ids }); this.redoSt = []; this.onchange(); return true;
  }
  apply(e, back) {
    if (e.type === 'move') for (const m of e.entries) { const v = back ? m.from : m.to; this.setOff(m.g, v[0], v[1]); }
    else if (e.type === 'del') for (const g of e.gs) { if (back) this.hidden.delete(g); else this.hidden.add(g); }
    else for (const i of e.ids) { if (back) this.hiddenL.delete(i); else this.hiddenL.add(i); }
  }
  undo() { const e = this.undoSt.pop(); if (!e) return; this.redoSt.push(e); this.apply(e, true); this.onchange(); }
  redo() { const e = this.redoSt.pop(); if (!e) return; this.undoSt.push(e); this.apply(e, false); this.onchange(); }
  rollbackTo(len, redoSt) { while (this.undoSt.length > len) this.apply(this.undoSt.pop(), true); this.redoSt = redoSt; this.onchange(); }

  toJSON(nameOf, partOfLeaf, ident) {
    const edits = [], deleted = [], glyphs = [], P = this.pending;
    for (const [g, v] of this.offs) edits.push({ id: g, object: nameOf(g), dx: v[0], dy: v[1], match: ident && ident.group(g) });
    for (const g of this.hidden) deleted.push({ id: g, object: nameOf(g), match: ident && ident.group(g) });
    for (const i of this.hiddenL) glyphs.push({ leaf: i, part: nameOf(partOfLeaf(i)), match: ident && ident.leaf(i, partOfLeaf(i)) });
    // edits that found no object in this recording are kept as they were, so they are not lost and may match again later
    return { version: 2, note: 'offsets in Manim scene units (+x right, +y up), applied after your layout code; deleted = not drawn; match = what the object is',
             edits: edits.concat(P.edits), deleted: deleted.concat(P.deleted), deleted_glyphs: glyphs.concat(P.deleted_glyphs) };
  }
  load(j, ident) {                                     // re-apply a saved edits file; with `ident`, objects are found by what they are
    this.clear(); const miss = [];
    const idOf = (e, find) => (ident && e.match) ? find(e.match) : (e.match ? null : (e.id !== undefined ? e.id : e.leaf));
    for (const e of j.edits || []) { const g = idOf(e, ident && ident.findGroup); if (g == null) { this.pending.edits.push(e); miss.push(e.object); } else this.setOff(g, e.dx, e.dy); }
    for (const e of j.deleted || []) { const g = idOf(e, ident && ident.findGroup); if (g == null) { this.pending.deleted.push(e); miss.push(e.object); } else this.hidden.add(g); }
    for (const e of j.deleted_glyphs || []) { const i = idOf(e, ident && ident.findLeaf); if (i == null) { this.pending.deleted_glyphs.push(e); miss.push(e.part); } else this.hiddenL.add(i); }
    this.onchange(); return miss;
  }
}
