"""Rebuild jiffle/frontend/app.js from ordered feature source fragments.

Edit files in jiffle/frontend/src/, then run this script before testing or
deploying. app.js remains the single browser entrypoint, so the generated file
stays compatible with the existing tests and Docker image.
"""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "jiffle" / "frontend"
SRC = FRONTEND / "src"


def build() -> None:
    parts = sorted(SRC.glob("*.js"))
    if not parts:
        raise SystemExit("No frontend source fragments found in jiffle/frontend/src")
    output = FRONTEND / "app.js"
    output.write_text("".join(part.read_text(encoding="utf-8") for part in parts), encoding="utf-8")
    print(f"Built {output} from {len(parts)} fragments")


if __name__ == "__main__":
    build()
