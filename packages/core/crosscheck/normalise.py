"""Independent check of recovery code normalisation, validation and seed64 in
spec/vectors/recovery-code.json, using only the Python standard library and
the official BIP-39 English word list.

    curl -sSfLO https://raw.githubusercontent.com/bitcoin/bips/master/bip-0039/english.txt
    # sha256 2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda
    python3 -I normalise.py english.txt [path/to/recovery-code.json]
"""

import hashlib
import json
import re
import sys
import unicodedata
from pathlib import Path

# Unicode White_Space property (PropList.txt), the set the spec's "white space" means.
WHITE_SPACE = re.compile(
    "[\u0009-\u000d \u0085   -     　]+"
)


def normalise(text: str) -> str:
    text = unicodedata.normalize("NFKD", text).lower()
    return WHITE_SPACE.sub(" ", text).strip(" ")


def check(text: str, words: list[str]) -> dict:
    index = {w: i for i, w in enumerate(words)}
    norm = normalise(text)
    parts = norm.split(" ") if norm else []
    unknown = [i + 1 for i, w in enumerate(parts) if w not in index]
    problems = []
    if len(parts) != 24:
        problems.append("word-count")
    if unknown:
        problems.append("unknown-words")
    entropy = None
    if not problems:
        bits = "".join(format(index[w], "011b") for w in parts)
        entropy = int(bits[:256], 2).to_bytes(32, "big")
        if hashlib.sha256(entropy).digest()[0] != int(bits[256:], 2):
            problems.append("checksum")
    return {"normalised": norm, "word_count": len(parts), "unknown": unknown, "problems": problems, "entropy": entropy}


def main() -> None:
    words = Path(sys.argv[1]).read_text().split()
    assert len(words) == 2048
    path = sys.argv[2] if len(sys.argv) > 2 else Path(__file__).parents[3] / "spec" / "vectors" / "recovery-code.json"
    vectors = json.loads(Path(path).read_text())
    failures = 0
    for case in vectors["cases"]:
        r = check(case["input"], words)
        seed64 = hashlib.pbkdf2_hmac("sha512", r["normalised"].encode(), b"mnemonic", 2048, 64)
        ok = (
            not r["problems"]
            and r["normalised"] == case["normalised"]
            and r["entropy"].hex() == case["entropy_hex"]
            and seed64.hex() == case["seed64_hex"]
        )
        failures += not ok
        print("ok  " if ok else "FAIL", case["comment"])
    for case in vectors["invalid"]:
        r = check(case["input"], words)
        ok = (
            r["normalised"] == case["normalised"]
            and r["word_count"] == case["word_count"]
            and r["unknown"] == case["unknown_word_positions"]
            and r["problems"] == case["problems"]
        )
        failures += not ok
        print("ok  " if ok else "FAIL", case["comment"])
    print(f"{failures} failures")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
