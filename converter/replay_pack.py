"""replay_pack: makes a recording small enough to open in a browser (format version 3).

What it does to a recording (the numbers come from a real 6-minute, 480p60 video: 595 MB of JSON -> a few MB):
  1. Frame rate: keeps every 2nd frame when the video is 60 fps (30 fps result). The player still seeks by frame number.
  2. Geometry and style are stored apart. A fade changes only the colour, so the shape is not repeated.
  3. A shape that only moved, scaled or rotated is stored as 6 numbers (an affine transform of its last stored shape).
  4. Points are rounded to 0.01 scene units (about half a pixel at 480p) and stored as small whole numbers: the change
     from the object's previous points (most of a shape stays put between frames), which compresses about 4x better.
  5. Pictures: an object that shows many pixel-effect variants keeps only the one shown the longest.
     Kept pictures are re-encoded as WebP.
"""
import io, base64, collections
import numpy as np

PT_DEC = 2          # decimals for points
AFF_TOL = 0.004     # scene units: max error allowed when a shape is stored as a transform
KEYS = ("f", "s", "bs", "w", "bw", "g", "op", "img")


def _q(p):
    return [round(x, PT_DEC) + 0.0 for x in p]


def _fit(base, cur):
    """Affine map base -> cur as [a,b,c,d,tx,ty] (x' = a x + c y + tx, y' = b x + d y + ty), or None if it does not fit."""
    if len(base) != len(cur) or len(base) < 6:
        return None
    A = np.asarray(base, dtype=float).reshape(-1, 2); B = np.asarray(cur, dtype=float).reshape(-1, 2)
    M = np.c_[A, np.ones(len(A))]
    X, _, rank, _ = np.linalg.lstsq(M, B, rcond=None)
    if rank < 3:
        return None
    prm = [round(float(X[0, 0]), 5), round(float(X[0, 1]), 5), round(float(X[1, 0]), 5), round(float(X[1, 1]), 5), round(float(X[2, 0]), 3), round(float(X[2, 1]), 3)]
    a, b, c, d, tx, ty = prm
    rec = np.c_[A[:, 0] * a + A[:, 1] * c + tx, A[:, 0] * b + A[:, 1] * d + ty]
    return prm if float(np.abs(rec - B).max()) <= AFF_TOL else None


def _affine_q(base, a):
    """The whole-number points the player computes from base and a (same arithmetic as the player, so both sides agree)."""
    A = np.asarray(base, dtype=float).reshape(-1, 2); aa, b, c, d, tx, ty = a
    X = A[:, 0] * aa + A[:, 1] * c + tx; Y = A[:, 0] * b + A[:, 1] * d + ty
    return [int(v) for v in np.floor(np.c_[X, Y].ravel() * 100 + 0.5)]


def pick_images(frames):
    """For every picture object: the variant that is on screen the longest."""
    use = collections.defaultdict(collections.Counter); state = {}; order = []
    for i, f in enumerate(frames):
        if "o" in f: order = f["o"]
        for k, v in f.get("s", {}).items(): state[int(k)] = v
        nxt = frames[i + 1]["n"] if i + 1 < len(frames) else f["n"] + f.get("r", 1)
        dur = max(1, nxt - f["n"])
        for oid in order:
            v = state.get(oid)
            if v and "img" in v: use[oid][v["img"]] += dur
    return {oid: c.most_common(1)[0][0] for oid, c in use.items()}


def to_webp(b64png, quality=80):
    from PIL import Image
    im = Image.open(io.BytesIO(base64.b64decode(b64png))); im.load()
    if im.mode == "RGBA" and im.getchannel("A").getextrema() == (255, 255): im = im.convert("RGB")
    b = io.BytesIO(); im.save(b, "WEBP", quality=quality, method=4)
    return "data:image/webp;base64," + base64.b64encode(b.getvalue()).decode()


def pack(data, step=None):
    """data: a version-1 recording (dict). Returns a version-3 recording (new dict)."""
    frames = data["frames"]; fps = data["meta"]["fps"]
    if step is None: step = max(1, round(fps / 30))              # target 30 fps
    keep = pick_images(frames)                                   # object id -> picture hash to show
    out = []; last = {}; base = {}; order = []; pending_o = None; pend = {}; pend_c = None
    for i, f in enumerate(frames):
        n, r = f["n"], f.get("r", 1)
        if "o" in f: pending_o = f["o"]
        if "c" in f: pend_c = f["c"]
        for k, v in f.get("s", {}).items(): pend[int(k)] = v    # later changes win
        m = -(-n // step) * step                                 # first kept frame at or after n
        last_record = i == len(frames) - 1
        if m >= n + r and not last_record:
            continue                                             # no kept frame in this span: changes wait for the next one
        if last_record: m = max(m, n)
        rec = {"n": m}
        if pending_o is not None and pending_o != order: rec["o"] = pending_o; order = pending_o
        pending_o = None
        if pend_c is not None: rec["c"] = [round(x, 3) for x in pend_c]; pend_c = None
        s = {}
        for oid, v in pend.items():
            v = dict(v)
            if "img" in v:
                v["img"] = keep.get(oid, v["img"])
            prev = last.get(oid, {}); d = {}
            for key in KEYS:
                if key in v and prev.get(key) != v[key]: d[key] = v[key]
            if "p" in v and "img" in v:
                ip = [round(x, 4) for x in v["p"]]
                if prev.get("ip") != ip: d["ip"] = ip
                last.setdefault(oid, {})["ip"] = ip
            elif "p" in v:
                q = [int(x) for x in np.floor(np.asarray(v["p"], dtype=float) * 100 + 0.5)]
                if prev.get("q") != q:
                    pf = [x / 100 for x in q]
                    a = _fit(base[oid], pf) if oid in base else None
                    if a is not None:
                        d["a"] = a; q = _affine_q(base[oid], a)       # what the player will hold after applying it
                    else:
                        pq = prev.get("q")
                        if pq is not None and len(pq) == len(q): d["d"] = [x - y for x, y in zip(q, pq)]
                        else: d["p"] = [q[0], q[1]] + [q[i] - q[i - 2] for i in range(2, len(q))]
                        base[oid] = pf
                    last.setdefault(oid, {})["q"] = q
            for key in KEYS:
                if key in v: last.setdefault(oid, {})[key] = v[key]
            if d: s[str(oid)] = d
        pend = {}
        if s: rec["s"] = s
        if len(rec) > 1 or not out: out.append(rec)
    if out: out[-1]["r"] = max(1, frames[-1]["n"] + frames[-1].get("r", 1) - out[-1]["n"])
    used = {h for h in keep.values()}
    imgs = {h: to_webp(b) for h, b in data.get("images", {}).items() if h in used}
    res = {k: v for k, v in data.items() if k not in ("frames", "images", "img_skipped")}
    res.update({"version": 3, "frames": out, "images": imgs})
    return res
