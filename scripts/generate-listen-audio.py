"""Generate offline neural English listening MP3 clips for v7.0 listen_choice questions.

Reads `data/quiz_bank.json`, selects every question where `type == "listen_choice"`
and both `audioText` and `audioUrl` are present, and synthesizes MP3 clips to:
  public/<audioUrl without leading "./">

Voices rotate across clear American and British neural speakers at `-5%` rate
for Shenzhen Grade-5 listening exam clarity. Zero manifest files are touched;
only clean `.mp3` files are written under `public/audio/voice/listen/`.

Usage:
  py -3 scripts/generate-listen-audio.py
  py -3 scripts/generate-listen-audio.py --force
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import sys
import tempfile
from pathlib import Path

import edge_tts

ROOT = Path(__file__).resolve().parent.parent
BANK_PATH = ROOT / "data" / "quiz_bank.json"
LISTEN_DIR = ROOT / "public" / "audio" / "voice" / "listen"
HASH_CACHE_PATH = Path(tempfile.gettempdir()) / "owland_listen_audio_hashes.json"

# Verified via `edge_tts.list_voices()` for natural Grade-5 listening variety.
VOICES: list[tuple[str, str]] = [
    ("en-US-AriaNeural", "-5%"),
    ("en-GB-HollieNeural", "-5%"),
    ("en-US-GuyNeural", "-5%"),
    ("en-GB-OliverNeural", "-5%"),
]

# Explicit per-question voice mapping so repeated listens stay consistent.
VOICE_OVERRIDES: dict[str, tuple[str, str]] = {
    "g5_eng_l01": ("en-US-AriaNeural", "-5%"),
    "g5_eng_l02": ("en-GB-OliverNeural", "-5%"),
    "g5_eng_l03": ("en-GB-HollieNeural", "-5%"),
    "g5_eng_l04": ("en-US-GuyNeural", "-5%"),
    "g5_eng_l05": ("en-US-AriaNeural", "-5%"),
    "g5_eng_l06": ("en-GB-OliverNeural", "-5%"),
    "g5_eng_l07": ("en-GB-HollieNeural", "-5%"),
    "g5_eng_l08": ("en-US-GuyNeural", "-5%"),
    "g5_eng_l09": ("en-US-AriaNeural", "-5%"),
    "g5_eng_l10": ("en-GB-HollieNeural", "-5%"),
    "g5_eng_l11": ("en-US-GuyNeural", "-5%"),
    "g5_eng_l12": ("en-GB-OliverNeural", "-5%"),
    "g5_eng_l13": ("en-US-AriaNeural", "-5%"),
    "g5_eng_l14": ("en-US-GuyNeural", "-5%"),
}

MIN_BYTES = 3072


def load_cache() -> dict[str, str]:
    if not HASH_CACHE_PATH.exists():
        return {}
    try:
        data = json.loads(HASH_CACHE_PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def save_cache(cache: dict[str, str]) -> None:
    HASH_CACHE_PATH.write_text(json.dumps(cache, ensure_ascii=False, indent=2), encoding="utf-8")


def item_hash(text: str, voice: str, rate: str) -> str:
    return hashlib.sha1(f"{text}|{voice}|{rate}".encode("utf-8")).hexdigest()[:16]


def resolve_output_path(audio_url: str) -> Path:
    rel = audio_url.strip()
    if rel.startswith("./"):
        rel = rel[2:]
    rel = rel.lstrip("/\\")
    out = (ROOT / "public" / rel).resolve()
    listen_root = LISTEN_DIR.resolve()
    if listen_root not in out.parents:
        raise ValueError(f"audioUrl must resolve inside {listen_root}: {audio_url!r}")
    return out


async def synth_one(
    sem: asyncio.Semaphore,
    qid: str,
    text: str,
    voice: str,
    rate: str,
    out_path: Path,
    expected_hash: str,
    cache: dict[str, str],
    force: bool,
) -> str:
    if (
        not force
        and out_path.exists()
        and out_path.stat().st_size > MIN_BYTES
        and cache.get(str(out_path)) == expected_hash
    ):
        return "cached"

    out_path.parent.mkdir(parents=True, exist_ok=True)
    async with sem:
        for attempt in range(4):
            try:
                comm = edge_tts.Communicate(text.strip(), voice, rate=rate)
                await comm.save(str(out_path))
                if out_path.exists() and out_path.stat().st_size > MIN_BYTES:
                    cache[str(out_path)] = expected_hash
                    return "generated"
                raise RuntimeError(
                    f"Output too small ({out_path.stat().st_size if out_path.exists() else 0} bytes)"
                )
            except Exception as exc:
                if attempt == 3:
                    raise RuntimeError(f"Failed TTS for {qid} ({voice}): {exc}") from exc
                await asyncio.sleep(0.8 * (attempt + 1))
    raise RuntimeError(f"Unreachable TTS state for {qid}")


async def main() -> int:
    parser = argparse.ArgumentParser(description="Synthesize English listening MP3 clips from quiz_bank.json")
    parser.add_argument("--force", action="store_true", help="Regenerate all clips ignoring cache")
    args = parser.parse_args()

    bank = json.loads(BANK_PATH.read_text(encoding="utf-8"))
    questions = list(bank.get("questions", []))
    for bank_ref in bank.get("banks", []):
        rel_file = str(bank_ref.get("file", "")).strip()
        if not rel_file:
            continue
        sub_path = (BANK_PATH.parent / rel_file).resolve()
        if BANK_PATH.parent.resolve() not in sub_path.parents:
            raise ValueError(f"bank file escapes data/: {rel_file!r}")
        if sub_path.exists():
            sub_bank = json.loads(sub_path.read_text(encoding="utf-8"))
            questions.extend(sub_bank.get("questions", []))
    items = [
        q
        for q in questions
        if q.get("type") == "listen_choice" and q.get("audioText") and q.get("audioUrl")
    ]
    if not items:
        print("No listen_choice questions found with audioText + audioUrl.")
        return 1

    LISTEN_DIR.mkdir(parents=True, exist_ok=True)
    cache = {} if args.force else load_cache()
    sem = asyncio.Semaphore(4)

    keep_files: set[Path] = set()
    tasks = []
    for idx, q in enumerate(items):
        qid = q["id"]
        text = str(q["audioText"]).strip()
        out_path = resolve_output_path(str(q["audioUrl"]))
        voice, rate = VOICE_OVERRIDES.get(qid, VOICES[idx % len(VOICES)])
        h = item_hash(text, voice, rate)
        keep_files.add(out_path)
        print(f"  queue {qid}: {voice} ({rate}) -> {out_path.name}")
        tasks.append((qid, out_path, asyncio.create_task(synth_one(sem, qid, text, voice, rate, out_path, h, cache, args.force))))

    generated = 0
    cached = 0
    for qid, out_path, task in tasks:
        status = await task
        size_kb = out_path.stat().st_size / 1024
        if status == "generated":
            generated += 1
        else:
            cached += 1
        print(f"  [{status}] {qid} -> {out_path.name} ({size_kb:.1f} KB)")

    # Remove stale mp3 files inside listen/ not referenced in quiz_bank.json
    removed = 0
    for existing in LISTEN_DIR.glob("*.mp3"):
        if existing.resolve() not in keep_files:
            existing.unlink()
            removed += 1

    save_cache(cache)

    total_bytes = sum(p.stat().st_size for p in keep_files)
    bad = [p for p in keep_files if not p.exists() or p.stat().st_size <= MIN_BYTES]
    if bad:
        print(f"ERROR: {len(bad)} clip(s) missing or <= {MIN_BYTES} bytes: {bad}", file=sys.stderr)
        return 1

    print(
        f"DONE: {len(keep_files)} mp3 files (generated={generated}, cached={cached}, removed={removed}), "
        f"{total_bytes / 1024:.1f} KB total -> {LISTEN_DIR}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
