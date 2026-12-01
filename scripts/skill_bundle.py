"""Assemble the portable Skill used by both distribution formats."""
import shutil


def copy_skill(root, destination):
    ignore = shutil.ignore_patterns("__pycache__", ".DS_Store")
    shutil.copytree(root / "integrations/codex/skills/obsidian-tldraw", destination,
                    ignore=ignore)
    scripts = destination / "scripts"
    scripts.mkdir()
    shutil.copy(root / "bridge.py", scripts / "bridge.py")
    shutil.copytree(root / "src", scripts / "src", ignore=ignore)
