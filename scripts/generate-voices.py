"""Generate expressive offline neural Chinese voice MP3 clips for IRON CLASH rival banter.

Reads the single-source-of-truth rival lines directly from:
  - src/ui/hub/quizCoach.ts (COACH_LINES_RIVAL + pickRivalContextLine)
  - src/art/battleVoice.ts  (BATTLE_VOICE_LINES.rival + contextual follow-ups)

Outputs:
  - public/audio/voice/q_<hash>.mp3
  - public/audio/voice/b_<hash>.mp3
  - public/audio/voice/manifest.json
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
from pathlib import Path

import edge_tts

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "public" / "audio" / "voice"
QUIZ_TS = ROOT / "src" / "ui" / "hub" / "quizCoach.ts"
BATTLE_TS = ROOT / "src" / "art" / "battleVoice.ts"
MECHAS_JSON = ROOT / "data" / "mechas.json"

QUIZ_VOICE = ("zh-CN-YunxiaNeural", "+10%", "+4Hz")

BATTLE_VOICES: dict[str, tuple[str, str, str]] = {
    "default": ("zh-CN-YunxiaNeural", "+12%", "+4Hz"),
    "valkyrie": ("zh-CN-XiaoyiNeural", "+12%", "+3Hz"),
    "ronin": ("zh-CN-YunxiNeural", "+10%", "+2Hz"),
    "titan": ("zh-CN-YunjianNeural", "+6%", "-4Hz"),
    "phantom": ("zh-CN-YunxiaNeural", "+14%", "+6Hz"),
}

SKIP_TOKENS = {
    "welcome",
    "correct",
    "streak2",
    "streak3",
    "streak4",
    "streak5",
    "retry_correct",
    "wrong",
    "too_fast",
    "gold",
    "silver",
    "bronze",
    "consolation",
    "rival",
    "warm",
    "p1",
    "p2",
    "big_hit",
    "parry",
    "combo",
    "ko",
    "ult",
    "guard_crush",
    "match_start",
    "fist_clash",
    "ultGeneric",
}


def tts_normalize(text: str) -> str:
    s = text.strip()
    s = s.replace("9漏鱼", "九漏鱼")
    s = s.replace("5比0", "五比零")
    s = s.replace("4比1", "四比一")
    s = s.replace("3比2", "三比二")
    s = s.replace("2比2", "二比二")
    s = s.replace("3比1", "三比一")
    s = s.replace("30题", "三十题")
    s = s.replace("1分", "一分")
    return s


def extract_single_quoted(block: str) -> list[str]:
    found: list[str] = []
    for m in re.finditer(r"'([^'\n]+)'", block):
        val = m.group(1).strip()
        if not val or val.startswith("ctx:") or val in SKIP_TOKENS:
            continue
        if re.fullmatch(r"[a-zA-Z0-9_:-]+", val):
            continue
        found.append(val)
    return found


def extract_quiz_lines() -> list[str]:
    src = QUIZ_TS.read_text(encoding="utf-8")
    pool_block = src[src.index("const COACH_LINES_RIVAL") : src.index("const COACH_LINE_POOLS")]
    ctx_block = src[src.index("private pickRivalContextLine") : src.index("private pickLine")]
    seen: set[str] = set()
    lines: list[str] = []
    for s in extract_single_quoted(pool_block) + extract_single_quoted(ctx_block):
        if s not in seen:
            seen.add(s)
            lines.append(s)
    return lines


def extract_battle_tasks() -> list[tuple[str, str]]:
    """Returns list of (mecha_key, text)."""
    src = BATTLE_TS.read_text(encoding="utf-8")
    rival_block = src[src.index("  rival: {") : src.index("  warm: {")]
    ult_start = rival_block.index("    ultByMecha: {")
    ult_end = rival_block.index("    ko: {")
    ult_block = rival_block[ult_start:ult_end]
    non_ult_block = rival_block[:ult_start] + rival_block[ult_end:]
    followup_block = src[src.index("if (persona === 'rival')") : src.index("if (!text) return false;")]

    tasks: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()

    def add(mecha: str, text: str) -> None:
        key = (mecha, text)
        if key not in seen:
            seen.add(key)
            tasks.append(key)

    for text in extract_single_quoted(non_ult_block) + extract_single_quoted(followup_block):
        add("default", text)

    # Parse ultByMecha dynamically for all mecha IDs in mechas.json (fallback to regex keys)
    mecha_ids: list[str] = []
    if MECHAS_JSON.exists():
        mecha_ids = list(json.loads(MECHAS_JSON.read_text(encoding="utf-8")).get("order", []))
    key_pat = "|".join(re.escape(mid) for mid in mecha_ids) if mecha_ids else r"[a-z0-9_]+"
    for m in re.finditer(rf"({key_pat}):\s*\[(.*?)\]", ult_block, re.S):
        mecha = m.group(1)
        for text in extract_single_quoted(m.group(2)):
            add(mecha, text)

    return tasks


def hash_name(prefix: str, key: str, voice: str, rate: str, pitch: str, spoken: str) -> str:
    payload = f"{key}|{voice}|{rate}|{pitch}|{spoken}".encode("utf-8")
    return f"{prefix}_{hashlib.sha1(payload).hexdigest()[:10]}.mp3"


async def synth_one(
    sem: asyncio.Semaphore,
    text: str,
    voice: str,
    rate: str,
    pitch: str,
    out_path: Path,
) -> None:
    if out_path.exists() and out_path.stat().st_size > 1200:
        return
    spoken = tts_normalize(text)
    async with sem:
        for attempt in range(4):
            try:
                comm = edge_tts.Communicate(spoken, voice, rate=rate, pitch=pitch)
                await comm.save(str(out_path))
                if out_path.exists() and out_path.stat().st_size > 400:
                    return
            except Exception as exc:
                if attempt == 3:
                    raise RuntimeError(f"Failed TTS for {text!r} ({voice}): {exc}") from exc
                await asyncio.sleep(0.8 * (attempt + 1))


async def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    quiz_lines = extract_quiz_lines()
    battle_tasks = extract_battle_tasks()
    print(f"Found {len(quiz_lines)} unique quiz rival lines, {len(battle_tasks)} battle rival clips.")

    sem = asyncio.Semaphore(8)
    jobs: list[asyncio.Task[None]] = []
    quiz_map: dict[str, str] = {}
    battle_map: dict[str, str] = {}

    q_voice, q_rate, q_pitch = QUIZ_VOICE
    for text in quiz_lines:
        fname = hash_name("q", text, q_voice, q_rate, q_pitch, tts_normalize(text))
        quiz_map[text] = f"./audio/voice/{fname}"
        jobs.append(asyncio.create_task(synth_one(sem, text, q_voice, q_rate, q_pitch, OUT_DIR / fname)))

    for mecha, text in battle_tasks:
        voice, rate, pitch = BATTLE_VOICES.get(mecha, BATTLE_VOICES["default"])
        map_key = f"{mecha}:{text}"
        fname = hash_name("b", map_key, voice, rate, pitch, tts_normalize(text))
        battle_map[map_key] = f"./audio/voice/{fname}"
        jobs.append(asyncio.create_task(synth_one(sem, text, voice, rate, pitch, OUT_DIR / fname)))

    done = 0
    for fut in asyncio.as_completed(jobs):
        await fut
        done += 1
        if done % 40 == 0 or done == len(jobs):
            print(f"  synthesized {done}/{len(jobs)}")

    # Prune stale mp3 files not referenced by current manifest
    keep = {Path(p).name for p in quiz_map.values()} | {Path(p).name for p in battle_map.values()}
    for f in OUT_DIR.glob("*.mp3"):
        if f.name not in keep:
            f.unlink()

    manifest_path = OUT_DIR / "manifest.json"
    manifest_path.write_text(
        json.dumps({"quiz": quiz_map, "battle": battle_map}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    total_bytes = sum(f.stat().st_size for f in OUT_DIR.glob("*.mp3"))
    print(f"DONE: {len(keep)} mp3 files, {total_bytes / 1024 / 1024:.2f} MB -> {manifest_path}")


if __name__ == "__main__":
    asyncio.run(main())
