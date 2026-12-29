"""replay_edits: applies the edits you made in the Manim Replay Editor to a normal render.

   Use it as a wrapper instead of the manim command (the workflow does this when "use_edits" is ticked):

       REPLAY_EDITS=replay-edits/<scene>.edits.json  python replay_edits.py -ql your_script.py YourScene

   or put   import replay_edits   at the top of your script (does nothing unless REPLAY_EDITS is set).

What it does: every frame, just before Manim draws, the objects you moved are shifted by your offsets and the
objects / glyphs you deleted are pushed off screen; right after drawing, every point is put back exactly. So your
animations, the beat cache and the recording (REPLAY_ONLY) see the untouched scene, only the pixels change.

How an edit finds its object: by what it IS, not by a number. The editor stores, for every edit,
   label   class name + text/LaTeX of the object (the same label the recorder shows),
   section the beat (next_section name) in which the object first appeared,
   occ     which one it is among the objects with that label created in that section (0, 1, 2 ...),
   k       (glyph deletions) which drawn piece of that object.
A change elsewhere in your script therefore does not break the edit. An edit whose object no longer exists is not
applied and is listed in the log as "[edits] NOT APPLIED".

beat_token(stem) is used by beat_cache: beats from the first edited section on get the edits in their cache key, so
only the beats that could look different are re-rendered.
"""
import os, sys, json, hashlib
import numpy as np

PATH = os.environ.get("REPLAY_EDITS", "")
S = {"cur": "", "occ": {}, "known": {}, "rules": {}, "claimed": set(), "applied": None, "token": "", "first_idx": None}
FAR = 1000.0


def label_of(top):                            # identical to replay_export.label_of
    t = getattr(top, "tex_string", None) or getattr(top, "text", None)
    if not t:
        for sub in getattr(top, "submobjects", [])[:3]:
            t = getattr(sub, "tex_string", None) or getattr(sub, "text", None)
            if t:
                break
    n = top.__class__.__name__
    return (n + ": " + str(t).strip().replace("\n", " ")[:40]) if t else n


def load_rules(path):
    with open(path, encoding="utf-8") as f:
        d = json.load(f)
    d = d.get("edits", d) if isinstance(d.get("edits"), dict) else d          # the editor's draft file wraps the edits
    rules = {}

    def rule(m):
        key = (m["label"], m.get("section", ""), int(m.get("occ", 0)))
        return rules.setdefault(key, {"dx": 0.0, "dy": 0.0, "hide": False, "glyphs": set(), "key": key})
    unmatched = 0
    for e in d.get("edits", []):
        if e.get("match"): r = rule(e["match"]); r["dx"], r["dy"] = float(e["dx"]), float(e["dy"])
        else: unmatched += 1
    for e in d.get("deleted", []):
        if e.get("match"): rule(e["match"])["hide"] = True
        else: unmatched += 1
    for e in d.get("deleted_glyphs", []):
        m = e.get("match")
        if m and "k" in m: rule(m)["glyphs"].add(int(m["k"]))
        else: unmatched += 1
    if unmatched:
        print(f"[edits] {unmatched} edit(s) in the file have no object description (saved by an old editor): open the scene in the editor and save again")
    S["token"] = hashlib.sha1(json.dumps(sorted(map(repr, rules.items())), default=str).encode()).hexdigest()[:12]
    S["sections_with_edits"] = {k[1] for k in rules}
    return rules


def scan(scene):                              # give every new top-level object its identity (label, section, occ)
    mine = S["known"]
    for top in scene.mobjects:
        if id(top) in mine:
            continue
        label = label_of(top); sec = S["cur"]; k = (label, sec)
        occ = S["occ"].get(k, 0); S["occ"][k] = occ + 1
        rule = S["rules"].get((label, sec, occ))
        mine[id(top)] = (top, rule)
        if rule is not None:
            S["claimed"].add(rule["key"])


def _leaves(top):
    from manim.mobject.types.vectorized_mobject import VMobject
    return [m for m in top.get_family() if isinstance(m, VMobject) and len(m.points)]


def _apply(scene):
    """Shift / hide now; returns what is needed to put every point back."""
    saved = []
    for top, rule in list(S["known"].values()):
        if rule is None:
            continue
        if rule["hide"]:
            for m in top.get_family():
                if len(m.points): saved.append((m, m.points)); m.points = m.points + np.array([FAR, FAR, 0.0])
            continue
        if rule["dx"] or rule["dy"]:
            off = np.array([rule["dx"], rule["dy"], 0.0])
            for m in top.get_family():
                if len(m.points): saved.append((m, m.points)); m.points = m.points + off
        if rule["glyphs"]:
            lv = _leaves(top)
            for k in rule["glyphs"]:
                if k < len(lv):
                    saved.append((lv[k], lv[k].points)); lv[k].points = lv[k].points + np.array([FAR, FAR, 0.0])
    return saved


def beat_token(stem):
    """"" until the first beat that has an edit; from then on a short hash of the edits (every later beat may be affected)."""
    if not S["rules"]:
        return ""
    if S["first_idx"] is None and stem in S["sections_with_edits"]:
        S["first_idx"] = stem
    return S["token"] if S["first_idx"] is not None else ""


def report():
    miss = [k for k in S["rules"] if k not in S["claimed"]]
    n = len(S["rules"])
    print(f"[edits] {n - len(miss)} of {n} edited objects found and changed")
    for label, sec, occ in miss:
        print(f"[edits] NOT APPLIED: {label!r} (#{occ} in section {sec!r}) no longer exists. Re-record, open the scene in the editor, and save the edits again.")


def enable():
    from manim.renderer.cairo_renderer import CairoRenderer
    from manim.scene.scene import Scene
    import atexit
    if not PATH or not os.path.isfile(PATH):
        print(f"[edits] no edits file at {PATH!r}: rendering without edits")
        return
    S["rules"] = load_rules(PATH)
    print(f"[edits] using {PATH}: {len(S['rules'])} edited objects")
    o_update, o_section, o_play, o_wait, o_add = CairoRenderer.update_frame, Scene.next_section, Scene.play, Scene.wait, Scene.add

    def update_frame(self, scene, *a, **k):
        scan(scene); saved = _apply(scene)
        try:
            return o_update(self, scene, *a, **k)
        finally:
            for m, pts in reversed(saved):
                m.points = pts

    def next_section(self, *a, **k):
        S["cur"] = a[0] if a else k.get("name", "unnamed")
        return o_section(self, *a, **k)

    def play(self, *a, **k):
        scan(self); r = o_play(self, *a, **k); scan(self); return r

    def wait(self, *a, **k):
        r = o_wait(self, *a, **k); scan(self); return r

    def add(self, *a, **k):
        r = o_add(self, *a, **k); scan(self); return r
    CairoRenderer.update_frame, Scene.next_section, Scene.play, Scene.wait, Scene.add = update_frame, next_section, play, wait, add
    atexit.register(report)


if __name__ == "__main__":
    sys.modules["replay_edits"] = sys.modules[__name__]      # beat_cache imports it by name: one shared state
    enable()
    from manim.__main__ import main
    sys.argv = ["manim"] + sys.argv[1:]
    main()
elif PATH:
    enable()
