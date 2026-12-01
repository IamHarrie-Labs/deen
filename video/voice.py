# Voices video/script.json with edge-tts and records word timings.
# Writes build/voice.wav (all scenes joined with a short gap) and build/timeline.json.
import asyncio, json, subprocess, os

HERE = os.path.dirname(os.path.abspath(__file__))
B = os.path.join(HERE, "build")
os.makedirs(os.path.join(B, "audio"), exist_ok=True)
import edge_tts

def dur(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path], capture_output=True, text=True)
    return float(out.stdout.strip())

async def main():
    s = json.load(open(os.path.join(HERE, "script.json"), encoding="utf-8"))
    t, scenes, parts = 0.6, [], []
    for sc in s["scenes"]:
        mp3 = os.path.join(B, "audio", sc["id"] + ".mp3")
        words = []
        c = edge_tts.Communicate(sc["say"], s["voice"], rate=s["rate"], pitch=s["pitch"], boundary="WordBoundary")
        with open(mp3, "wb") as f:
            async for ch in c.stream():
                if ch["type"] == "audio":
                    f.write(ch["data"])
                elif ch["type"] == "WordBoundary":
                    words.append({"w": ch["text"], "t": round(t + ch["offset"] / 1e7, 3), "d": round(ch["duration"] / 1e7, 3)})
        d = dur(mp3)
        scenes.append({"id": sc["id"], "start": round(t, 3), "end": round(t + d, 3), "words": words})
        parts.append((mp3, t))
        t += d + s["gap"]
    total = t + 1.6
    # mix the scene clips at their offsets into one track
    args = ["ffmpeg", "-y", "-v", "error"]
    for p, _ in parts: args += ["-i", p]
    flt = "".join(f"[{i}]adelay={int(o*1000)}|{int(o*1000)}[a{i}];" for i, (_, o) in enumerate(parts))
    flt += "".join(f"[a{i}]" for i in range(len(parts))) + f"amix=inputs={len(parts)}:normalize=0,apad=whole_dur={total}[out]"
    args += ["-filter_complex", flt, "-map", "[out]", "-ac", "2", "-ar", "48000", os.path.join(B, "voice.wav")]
    subprocess.run(args, check=True)
    json.dump({"total": round(total, 3), "scenes": scenes}, open(os.path.join(B, "timeline.json"), "w"), indent=1)
    print("total", round(total, 2))
    for sc in scenes: print(sc["id"], sc["start"], sc["end"])

asyncio.run(main())
