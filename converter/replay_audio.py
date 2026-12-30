"""replay_audio: builds the small voice and music files that go with a scene file.

   python replay_audio.py <scene.replay.json.gz> <clip_dir> <out_prefix> [music_file]

   clip_dir     the folder with your narration clips, one per beat, named after the beat (introA.mp3, simpA.mp3 ...)
   out_prefix   writes <out_prefix>.voice.ogg and <out_prefix>.music.ogg
   music_file   the finished music bed (default: <clip_dir>/music_faded.wav)

Each clip is placed where its beat (section) starts in the scene file, so voice and picture line up on the same clock.
Both files are Opus (voice 24 kbps mono, music 40 kbps stereo): about 1 MB and 2 MB for six minutes.
Needs ffmpeg with libopus.
"""
import sys, os, json, gzip, subprocess, shutil, glob

EXT = (".mp3", ".wav", ".m4a", ".ogg", ".flac")


def _opus(cmd_in, prefix_ext, ch, kbps):
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error"] + cmd_in + ["-ac", str(ch), "-c:a", "libopus", "-b:a", f"{kbps}k", prefix_ext], check=True)


def _mix_log(items, prefix_ext, ch, kbps):
    """items: [(file, seconds, gain dB or None)] placed on one timeline."""
    cmd, parts = [], []
    for i, (p, t, g) in enumerate(items):
        cmd += ["-i", p]
        vol = f",volume={g}dB" if g else ""
        parts.append(f"[{i}:a]aformat=sample_rates=48000:channel_layouts={'mono' if ch == 1 else 'stereo'}{vol},adelay={int(round(max(t, 0) * 1000))}:all=1[a{i}]")
    mix = "".join(f"[a{i}]" for i in range(len(items))) + f"amix=inputs={len(items)}:normalize=0:duration=longest[o]"
    _opus(cmd + ["-filter_complex", ";".join(parts + [mix]), "-map", "[o]"], prefix_ext, ch, kbps)


def build(scene, clip_dir, prefix, music=None):
    with (gzip.open if scene.endswith(".gz") else open)(scene, "rt") as f:
        doc = json.load(f)
    secs, log = doc.get("sections", []), [e for e in doc.get("audio", []) if os.path.isfile(e["file"])]
    out = {}
    # 1) beat cache: the finished voice and music tracks (music = bed + logo song + sound effects)
    hv = sorted(glob.glob(os.path.join("out", "beats", "*", "*", "_editor_voice.wav")), key=os.path.getmtime)
    hm = sorted(glob.glob(os.path.join("out", "beats", "*", "*", "_editor_music.wav")), key=os.path.getmtime)
    if hv and hm and not music:
        _opus(["-i", hv[-1]], prefix + ".voice.ogg", 1, 24); out["voice"] = prefix + ".voice.ogg"
        _opus(["-i", hm[-1]], prefix + ".music.ogg", 2, 40); out["music"] = prefix + ".music.ogg"
        for p in (hv[-1], hm[-1]): os.remove(p)                      # scratch files, rebuilt on every run
        print("[replay_audio] voice and music taken from the beat cache (music includes the logo song and sound effects)")
    # 2) every sound the script added (narration clips, music bed, logo song, effects), at the time it was added
    elif log and not music:
        v = [(e["file"], e["t"], e.get("gain")) for e in log if e.get("narr")]
        m = [(e["file"], e["t"], e.get("gain")) for e in log if not e.get("narr")]
        if v: _mix_log(v, prefix + ".voice.ogg", 1, 24); out["voice"] = prefix + ".voice.ogg"
        if m: _mix_log(m, prefix + ".music.ogg", 2, 40); out["music"] = prefix + ".music.ogg"
        print(f"[replay_audio] from the sound log: {len(v)} narration clips, {len(m)} music / effect sounds")
    else:
        clips = []
        for s in secs:
            if s["name"] == "pad": continue
            for e in EXT:
                p = os.path.join(clip_dir, s["name"] + e)
                if os.path.isfile(p): clips.append((p, s["t"])); break
        if clips:
            _mix_log([(p, t, None) for p, t in clips], prefix + ".voice.ogg", 1, 24); out["voice"] = prefix + ".voice.ogg"
            print(f"[replay_audio] voice: {len(clips)} clips placed at their beat starts")
        else:
            print("[replay_audio] no narration clips found in", clip_dir)
        music = music or os.path.join(clip_dir, "music_faded.wav")
        if os.path.isfile(music):
            _opus(["-i", music], prefix + ".music.ogg", 2, 40); out["music"] = prefix + ".music.ogg"
        else:
            print("[replay_audio] no music bed at", music)
    for k, p in out.items(): print(f"[replay_audio] {k}: {p} {os.path.getsize(p)/1e6:.2f} MB")
    return out


if __name__ == "__main__":
    if len(sys.argv) < 4 or not shutil.which("ffmpeg"):
        sys.exit(__doc__)
    build(sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4] if len(sys.argv) > 4 else None)
