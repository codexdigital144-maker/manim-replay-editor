// editmodel.js: what the user changed. Offsets and deletions only; the recording itself is never touched.
// Undo and redo live here too. Nothing in this file knows about keys or drawing.

const r3 = (n) => Math.round(n * 1000) / 1000;

export class EditModel {
  constructor() { this.clear(); this.onchange = () => {}; }
  clear() { this.offs = new Map(); this.hidden = new Set(); this.hiddenL = new Set(); this.undoSt = []; this.redoSt = []; }
  get empty() { return !this.offs.size && !this.hidden.size && !this.hiddenL.size; }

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

  toJSON(nameOf, partOfLeaf) {
    const edits = [], deleted = [], glyphs = [];
    for (const [g, v] of this.offs) edits.push({ id: g, object: nameOf(g), dx: v[0], dy: v[1] });
    for (const g of this.hidden) deleted.push({ id: g, object: nameOf(g) });
    for (const i of this.hiddenL) glyphs.push({ leaf: i, part: nameOf(partOfLeaf(i)) });
    return { note: 'offsets in Manim scene units (+x right, +y up), applied after your layout code; deleted = not drawn', edits, deleted, deleted_glyphs: glyphs };
  }
  load(j) {                                            // re-apply a saved edits file (ids are stable when the script is unchanged)
    this.clear();
    for (const e of j.edits || []) this.setOff(e.id, e.dx, e.dy);
    for (const d of j.deleted || []) this.hidden.add(d.id);
    for (const d of j.deleted_glyphs || []) this.hiddenL.add(d.leaf);
    this.onchange();
  }
}
