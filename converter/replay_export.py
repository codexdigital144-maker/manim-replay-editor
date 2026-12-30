"""replay_export: records what Manim draws, frame by frame, into a scene file for the Manim Replay Editor.

Two kinds of run, so your normal renders keep their cache and stay fast:

   Normal render (cache on, as always):          manim -ql your_script.py YourScene
   Recording run (also makes the mp4 as usual):   set REPLAY_ONLY=1   then the same manim command
                                                  (PowerShell: $env:REPLAY_ONLY=1)

1) As a module, one line at the top of your script (put this file in your my_modules folder):

       import replay_export            # or:  from my_modules import replay_export

   With REPLAY_ONLY unset the import does nothing at all, so it is safe to leave in.
   With REPLAY_ONLY=1 it records every frame and writes <YourScene>.replay.json.gz next to where you ran the command.

2) As a wrapper (no change to your script; always a recording run):

       python replay_export.py -ql your_script.py YourScene

Why a separate run: Manim skips animations it has cached, and a skipped animation leaves no frames to record.
So a recording run turns the cache off and renders everything. Do it when you want to edit, not on every render.

Options (environment variables):
   REPLAY_ONLY        1 = recording run
   REPLAY_OUT         output path (default: ./<SceneName>.replay.json.gz)
   REPLAY_MAX_IMAGES  max different pictures to store while recording (default 400)
   REPLAY_RAW         1 = skip the size reduction and write the full-size version 1 file (huge)

Cut a recording to a time range:   python replay_export.py slice in.replay.json.gz out.replay.json.gz 12.4 [end]
"""
import os, sys, json, gzip, base64, io, hashlib, atexit
import numpy as np
from manim import config
from manim.renderer.cairo_renderer import CairoRenderer
from manim.scene.scene import Scene
from manim.mobject.types.vectorized_mobject import VMobject
from manim.mobject.types.image_mobject import AbstractImageMobject

FORMAT, VERSION = "manim-replay", 1      # replay_pack turns version 1 into the small version 2
RECORD_ONLY = os.environ.get("REPLAY_ONLY", "") not in ("", "0")
MAX_IMAGES = int(os.environ.get("REPLAY_MAX_IMAGES", "400"))
st = {"frames": [], "ids": {}, "sig": {}, "order": None, "images": {}, "img_skipped": 0, "sections": [],
      "scene": None, "meta": None, "last_cam": None, "grp": {}, "gnames": {}, "keep": [], "name": "scene",
      "sec": "", "tops": {}, "occ": {}, "gdesc": {}, "ldesc": {}, "marks": [], "assembled": False, "audio": []}


def oid(m):                                   # a stable small number per object, in order of first appearance
    k = id(m)
    if k not in st["ids"]:
        st["ids"][k] = len(st["ids"]) + 1
        st["keep"].append(m)                  # keep alive so python ids are never reused
    return st["ids"][k]


def r(a, n=3):
    return np.round(np.asarray(a, dtype=float), n)


def vstate(m):
    pts = m.points
    if len(pts) == 0:
        return None
    fill = m.get_fill_rgbas(); stroke = m.get_stroke_rgbas(); bstroke = m.get_stroke_rgbas(background=True)
    s = {"p": r(pts[:, :2]).ravel().tolist(),
         "f": r(fill[0]).tolist() if len(fill) else [0, 0, 0, 0],
         "s": r(stroke[0]).tolist() if len(stroke) else [0, 0, 0, 0],
         "w": round(float(m.get_stroke_width()), 3),
         "bw": round(float(m.get_stroke_width(background=True)), 3),
         "bs": r(bstroke[0]).tolist() if len(bstroke) else [0, 0, 0, 0]}
    if len(fill) > 1 or len(stroke) > 1:
        s["grad"] = 1                         # gradients are flattened to their first colour
    return s


def istate(m):
    pa = m.pixel_array
    h = hashlib.md5(np.ascontiguousarray(pa).tobytes()).hexdigest()[:16]
    if h not in st["images"]:
        if len(st["images"]) >= MAX_IMAGES:
            st["img_skipped"] += 1
            return None
        from PIL import Image
        im = Image.fromarray(pa if pa.shape[-1] == 4 else np.dstack([pa, np.full(pa.shape[:2], 255, np.uint8)]))
        b = io.BytesIO(); im.save(b, "PNG")
        st["images"][h] = base64.b64encode(b.getvalue()).decode()
    return {"img": h, "p": r(m.points[:3, :2]).ravel().tolist(), "op": round(float(getattr(m, "fill_opacity", 1) or 1), 3)}


def label_of(top):                            # a readable name for an object: class name plus its text or LaTeX
    t = getattr(top, "tex_string", None) or getattr(top, "text", None)
    if not t:
        for sub in getattr(top, "submobjects", [])[:3]:
            t = getattr(sub, "tex_string", None) or getattr(sub, "text", None)
            if t:
                break
    n = top.__class__.__name__
    return (n + ": " + str(t).strip().replace("\n", " ")[:40]) if t else n


def group_of(m):                              # the top-level scene object that owns this drawn piece
    if id(m) not in st["grp"]:
        for top in st["scene"].mobjects:
            for sub in top.get_family():
                st["grp"].setdefault(id(sub), top)
    top = st["grp"].get(id(m))
    if top is None:
        return 0
    g = oid(top)
    st["gnames"].setdefault(g, label_of(top))
    return g


# ---- identity: what an object IS (label, beat it first appeared in, which one of that kind), so a recording made in
# an earlier run can be put together with the beats drawn in this run (per-beat recording, see begin_beat / finish)
def _leaves_of(top):
    return [x for x in top.get_family() if isinstance(x, (VMobject, AbstractImageMobject)) and len(x.points)]


def scan_tops(scene, transient=False):        # called at play / wait / add / section boundaries, also in skipped (cached) beats
    for top in scene.mobjects:
        if id(top) in st["tops"]:
            continue
        lab = label_of(top); lab = ("~" + lab) if transient else lab      # objects seen only mid-frame: own counter, never disturbs the others
        k = (lab, st["sec"]); n = st["occ"].get(k, 0); st["occ"][k] = n + 1
        st["tops"][id(top)] = ([lab, st["sec"], n], top)


def _gdesc(top):
    if id(top) not in st["tops"]:
        scan_tops(st["scene"], transient=True)
    return st["tops"].get(id(top), ([label_of(top), st["sec"], 0], top))[0]


def snapshot():
    sc = st["scene"]; cam = sc.renderer.camera
    mobs = cam.get_mobjects_to_display(sc.mobjects, include_submobjects=True)
    order, sets = [], {}
    for m in mobs:
        if isinstance(m, VMobject): s = vstate(m)
        elif isinstance(m, AbstractImageMobject): s = istate(m)
        else: s = None
        if s is None:
            continue
        new_leaf = id(m) not in st["ids"]
        i = oid(m); order.append(i)
        s["g"] = group_of(m)
        if new_leaf:
            top = st["grp"].get(id(m))
            if top is not None:
                fam = _leaves_of(top)
                st["ldesc"][i] = _gdesc(top) + [next((j for j, x in enumerate(fam) if x is m), 0)]
                st["gdesc"][s["g"]] = _gdesc(top)
        key = json.dumps(s, separators=(",", ":"))
        if st["sig"].get(i) != key:           # only changes are stored
            st["sig"][i] = key; sets[i] = s
    fr = {}
    if order != st["order"]:
        fr["o"] = order; st["order"] = order
    if sets:
        fr["s"] = sets
    frame = getattr(cam, "frame", None)
    if frame is not None:
        c = [round(float(frame.get_center()[0]), 3), round(float(frame.get_center()[1]), 3), round(float(frame.width), 3)]
        if c != st["last_cam"]:
            fr["c"] = c; st["last_cam"] = c
    return fr


_orig_render = CairoRenderer.render
_orig_add = CairoRenderer.add_frame
_orig_section = Scene.next_section


def _render(self, scene, time, moving_mobjects=None):
    st["scene"] = scene; st["name"] = scene.__class__.__name__
    if st["meta"] is None:
        cam = self.camera
        try: bg = cam.background_color.to_hex()
        except Exception: bg = "#000000"
        st["meta"] = {"fps": cam.frame_rate, "fw": cam.frame_width, "fh": cam.frame_height, "pw": cam.pixel_width, "ph": cam.pixel_height, "bg": bg}
    return _orig_render(self, scene, time, moving_mobjects)


def _add_frame(self, frame, num_frames=1):
    if not self.skip_animations and st["scene"] is not None:
        fr = snapshot(); fr["n"] = int(round(self.time * self.camera.frame_rate)); fr["r"] = num_frames
        st["frames"].append(fr)
    return _orig_add(self, frame, num_frames)


def _next_section(self, *args, **kwargs):     # section names and start times, so the player can show where you are
    name = args[0] if args else kwargs.get("name", "unnamed")
    scan_tops(self)
    st["sec"] = name
    st["sections"].append({"name": name, "t": round(float(self.renderer.time), 3)})
    return _orig_section(self, *args, **kwargs)


# ---- per-beat recording (used by beat_cache.py): only the beats that were re-rendered are recorded again; the others
# bring the recording stored next to their video. Each beat's recording is stored in the small v3 format, with the
# description of every object it uses, and finish() puts all of them together under fresh numbers.
def begin_beat(scene, stem):
    """Call when a beat starts (before its section). The first frame of the beat then carries the full picture."""
    st["scene"] = scene
    fps = (st["meta"] or {}).get("fps") or config.frame_rate
    st["sig"] = {}; st["order"] = None; st["last_cam"] = None
    st["marks"].append((stem, len(st["frames"]), int(round(scene.renderer.time * fps))))


def piece_file(dir_, stem, key):
    return os.path.join(str(dir_), f"{stem}-{key}.rec.json.gz")


def has_piece(dir_, stem, key):
    return os.path.isfile(piece_file(dir_, stem, key))


def _make_piece(i, dir_, stem, key):
    _, a, n0 = st["marks"][i]
    b = st["marks"][i + 1][1] if i + 1 < len(st["marks"]) else len(st["frames"])
    frames = []
    for f in st["frames"][a:b]:
        g = dict(f); g["n"] = f["n"] - n0; frames.append(g)
    used, gs = set(), set()
    for f in frames:
        used.update(f.get("o", []))
        for k, v in f.get("s", {}).items():
            used.add(int(k)); gs.add(v.get("g", 0))
    imgs = {v["img"]: st["images"][v["img"]] for f in frames for v in f.get("s", {}).values() if "img" in v and v["img"] in st["images"]}
    raw = {"meta": st["meta"], "frames": frames, "images": imgs, "names": {}}
    try: from . import replay_pack
    except ImportError: import replay_pack
    packed = replay_pack.pack(raw) if frames else {"frames": [], "images": {}}
    piece = {"v3": {"frames": packed["frames"], "images": packed["images"]}, "meta": st["meta"],
             "ldesc": {str(k): st["ldesc"][k] for k in used if k in st["ldesc"]},
             "gdesc": {str(k): st["gdesc"][k] for k in gs if k in st["gdesc"]}}
    with gzip.open(piece_file(dir_, stem, key), "wt") as fh:
        json.dump(piece, fh, separators=(",", ":"))
    return piece


def finish(dir_, beats):
    """beats: [(stem, key, cached)] in order. Writes the full scene file from stored + fresh pieces. Returns True if done."""
    if not st["marks"] or len(st["marks"]) != len(beats):
        return False
    out = os.environ.get("REPLAY_OUT") or (st["name"] + ".replay.json.gz")
    ids, names, frames, images, meta = {}, {}, [], {}, None

    def num(k):
        if k not in ids: ids[k] = len(ids) + 1
        return ids[k]
    for i, (stem, key, cached) in enumerate(beats):
        n0 = st["marks"][i][2]
        if cached:
            if not has_piece(dir_, stem, key):
                print(f"[replay_export] beat {stem}: no stored recording, scene file not written"); return False
            with gzip.open(piece_file(dir_, stem, key), "rt") as fh: pc = json.load(fh)
        else:
            pc = _make_piece(i, dir_, stem, key)
        meta = meta or pc.get("meta")
        L, G = pc["ldesc"], pc["gdesc"]
        gmap = {}

        def gid(g):
            g = str(g)
            if g not in gmap:
                d = G.get(g)
                if d is None: return 0
                gmap[g] = num(("g",) + tuple(d)); names[gmap[g]] = d[0].lstrip("~")
            return gmap[g]
        for rec in pc["v3"]["frames"]:
            r = {"n": rec["n"] + n0}
            if "r" in rec: r["r"] = rec["r"]
            if "c" in rec: r["c"] = rec["c"]
            if "o" in rec: r["o"] = [num(("l",) + tuple(L[str(x)])) for x in rec["o"] if str(x) in L]
            if "s" in rec:
                r["s"] = {}
                for k, v in rec["s"].items():
                    if k not in L: continue
                    v = dict(v)
                    if "g" in v: v["g"] = gid(v["g"])
                    r["s"][str(num(("l",) + tuple(L[k])))] = v
            frames.append(r)
        images.update(pc["v3"]["images"])
    if not frames or meta is None:
        return False
    data = {"format": FORMAT, "version": 3, "names": names, "meta": meta, "sections": st["sections"], "frames": frames, "images": images}
    with (gzip.open if out.endswith(".gz") else open)(out, "wt") as f:
        json.dump(data, f, separators=(",", ":"))
    st["assembled"] = True
    print(f"[replay_export] wrote {out}: {len(frames)} frame records, {len(ids)} objects, {sum(1 for _, _, c in beats if not c)} beats recorded, "
          f"{sum(1 for _, _, c in beats if c)} reused, {os.path.getsize(out)/1e6:.1f} MB")
    return True


def dump():
    if st["assembled"] or not st["frames"]:
        return
    out = os.environ.get("REPLAY_OUT") or (st["name"] + ".replay.json.gz")
    data = {"format": FORMAT, "version": VERSION, "names": st["gnames"], "meta": st["meta"], "sections": st["sections"],
            "frames": st["frames"], "images": st["images"], "img_skipped": st["img_skipped"], "audio": _audio_log()}
    if not os.environ.get("REPLAY_RAW"):      # make it small: 30 fps, shapes as transforms, one picture per effect (see replay_pack.py)
        try: from . import replay_pack
        except ImportError: import replay_pack
        data = replay_pack.pack(data)
    opener = gzip.open if out.endswith(".gz") else open
    with opener(out, "wt") as f:
        json.dump(data, f, separators=(",", ":"))
    print(f"[replay_export] wrote {out}: {len(st['frames'])} frame records, {len(st['ids'])} objects, "
          f"{len(st['images'])} images ({st['img_skipped']} skipped), {os.path.getsize(out)/1e6:.1f} MB")


def _audio_log():
    """Every sound the script put on the soundtrack: {t seconds, file, gain dB, narr = it is a narration clip}."""
    narr = {os.path.abspath(str(p)) for _, p in getattr(st["scene"], "clip_log", [])}
    return [dict(e, narr=e["file"] in narr) for e in st["audio"]]


def _wrap_scan(fn, before):
    def w(self, *a, **k):
        if before: scan_tops(self)
        r = fn(self, *a, **k); scan_tops(self); return r
    return w


def enable():
    config.disable_caching = True             # cached animations leave no frames, so a recording run plays everything
    CairoRenderer.render = _render; CairoRenderer.add_frame = _add_frame; Scene.next_section = _next_section
    o_add_sound = Scene.add_sound

    def _add_sound(self, sound_file, time_offset=0, gain=None, **kw):       # noted even while animations are skipped
        try:
            st["scene"] = st["scene"] or self
            st["audio"].append({"t": round(self.renderer.time + (time_offset or 0), 3), "file": os.path.abspath(str(sound_file)), "gain": gain})
        except Exception:
            pass
        return o_add_sound(self, sound_file, time_offset=time_offset, gain=gain, **kw)
    Scene.add_sound = _add_sound
    Scene.play = _wrap_scan(Scene.play, True); Scene.wait = _wrap_scan(Scene.wait, False); Scene.add = _wrap_scan(Scene.add, False)
    atexit.register(dump)


def slice_scene(src, dst, t0, t1=None):
    """Cut a recording to [t0, t1) seconds. The first kept frame carries the full state so playback starts correctly."""
    def load(p):
        with (gzip.open if p.endswith(".gz") else open)(p, "rt") as f: return json.load(f)
    d = load(src); fps = d["meta"]["fps"]; n0 = int(round(t0 * fps)); n1 = None if t1 is None else int(round(t1 * fps))
    state, order, cam, out, started = {}, [], None, [], False
    for f in d["frames"]:
        if "o" in f: order = f["o"]
        for k, v in f.get("s", {}).items(): state[str(k)] = v
        if "c" in f: cam = f["c"]
        end = f["n"] + f["r"]
        if end <= n0: continue
        if n1 is not None and f["n"] >= n1: break
        if not started:
            started = True
            nf = {"n": 0, "r": end - n0, "o": order, "s": {str(k): state[str(k)] for k in order if str(k) in state}}
            if cam: nf["c"] = cam
            out.append(nf)
        else:
            nf = dict(f); nf["n"] = f["n"] - n0; out.append(nf)
    used = {v["img"] for f in out for v in f.get("s", {}).values() if "img" in v}
    secs = [{"name": s["name"], "t": round(s["t"] - t0, 3)} for s in d["sections"] if s["t"] >= t0 - 1e-6 and (t1 is None or s["t"] < t1)]
    d.update({"frames": out, "images": {h: d["images"][h] for h in used}, "sections": secs})
    with (gzip.open if dst.endswith(".gz") else open)(dst, "wt") as f: json.dump(d, f, separators=(",", ":"))
    print(f"[replay_export] wrote {dst}: {len(out)} frame records, {len(used)} images")


if __name__ == "__main__":
    if len(sys.argv) >= 5 and sys.argv[1] == "slice":
        slice_scene(sys.argv[2], sys.argv[3], float(sys.argv[4]), float(sys.argv[5]) if len(sys.argv) > 5 else None)
    else:                                     # wrapper mode: a recording run through the manim command
        sys.modules["replay_export"] = sys.modules[__name__]
        enable()
        if os.environ.get("REPLAY_EDITS"):
            import replay_edits                # applies your edits while recording (the recording itself stays unedited)
        from manim.__main__ import main
        sys.argv = ["manim"] + sys.argv[1:]
        main()
elif RECORD_ONLY:
    enable()                                  # imported as a module during a recording run
