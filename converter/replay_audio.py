"""replay_audio: builds the small voice and music files that go with a scene file.

   python replay_audio.py <scene.replay.json.gz> <clip_dir> <out_prefix> [music_file]

   clip_dir     the folder with your narration clips, one per beat, named after the beat (introA.mp3, simpA.mp3 ...)
   out_prefix   writes <out_prefix>.voice.ogg and <out_prefix>.music.ogg
   music_file   the finished music bed (default: <clip_dir>/music_faded.wav)

Each clip is placed where its beat (section) starts in the scene file, so voice and picture line up on the same clock.
Both files are Opus (voice 24 kbps mono, music 40 kbps stereo): about 1 MB and 2 MB for six minutes.
Needs ffmpeg with libopus.
"""
import sys, os, json, gzip, subprocess, shutil

EXT = (".mp3", ".wav", ".m4a", ".ogg", ".flac")


def build(scene, clip_dir, prefix, music=None):
    with (gzip.open if scene.endswith(".gz") else open)(scene, "rt") as f:
        secs = json.load(f).get("sections", [])
    clips = []
    for s in secs:
        if s["name"] == "pad": continue
        for e in EXT:
            p = os.path.join(clip_dir, s["name"] + e)
            if os.path.isfile(p): clips.append((p, s["t"])); break
    out = {}
    if clips:
        cmd = ["ffmpeg", "-y", "-loglevel", "error"]
        for p, _ in clips: cmd += ["-i", p]
        parts = [f"[{i}:a]aformat=sample_rates=48000:channel_layouts=mono,adelay={int(round(t * 1000))}:all=1[a{i}]" for i, (_, t) in enumerate(clips)]
        mix = "".join(f"[a{i}]" for i in range(len(clips))) + f"amix=inputs={len(clips)}:normalize=0:duration=longest[v]"
        cmd += ["-filter_complex", ";".join(parts + [mix]), "-map", "[v]", "-ac", "1", "-c:a", "libopus", "-b:a", "24k", prefix + ".voice.ogg"]
        subprocess.run(cmd, check=True); out["voice"] = prefix + ".voice.ogg"
        print(f"[replay_audio] voice: {len(clips)} clips placed at their beat starts")
    else:
        print("[replay_audio] no narration clips found in", clip_dir)
    music = music or os.path.join(clip_dir, "music_faded.wav")
    if os.path.isfile(music):
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", music, "-ac", "2", "-c:a", "libopus", "-b:a", "40k", prefix + ".music.ogg"], check=True)
        out["music"] = prefix + ".music.ogg"
    else:
        print("[replay_audio] no music bed at", music)
    for k, p in out.items(): print(f"[replay_audio] {k}: {p} {os.path.getsize(p)/1e6:.2f} MB")
    return out


if __name__ == "__main__":
    if len(sys.argv) < 4 or not shutil.which("ffmpeg"):
        sys.exit(__doc__)
    build(sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4] if len(sys.argv) > 4 else None)
