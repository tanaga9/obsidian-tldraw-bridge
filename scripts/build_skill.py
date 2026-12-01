#!/usr/bin/env python3
"""Build a portable Skill; no installation or account changes."""
from pathlib import Path
import shutil

if __package__:
    from .skill_bundle import copy_skill
else:
    from skill_bundle import copy_skill

root = Path(__file__).resolve().parents[1]
out = root / "dist" / "obsidian-tldraw"
if out.exists():
    shutil.rmtree(out)
copy_skill(root, out)
print(out)
