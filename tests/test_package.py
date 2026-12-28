from pathlib import Path
import json
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from urllib.parse import unquote, urlsplit

ROOT=Path(__file__).resolve().parents[1]


def markdown_prose(document):
    return re.sub(r"```.*?```", "", document.read_text(encoding="utf-8"), flags=re.S)


def local_links(document):
    for target in re.findall(r"(?<!!)\[[^\]]+\]\(([^\s)]+)\)", markdown_prose(document)):
        url = urlsplit(target)
        if not url.scheme and not url.netloc:
            linked = document.parent / unquote(url.path) if url.path else document
            yield linked.resolve(), unquote(url.fragment)


def heading_ids(document):
    # Skill links use plain ATX headings, with punctuation removed in fragments.
    headings = re.findall(r"^#{1,6}\s+(.+)$", markdown_prose(document), flags=re.M)
    return {re.sub(r"[^\w -]", "", heading.strip().lower()).replace(" ", "-") for heading in headings}


class PackageTest(unittest.TestCase):
    def test_standalone_plugin(self):
        package=ROOT/"plugins/obsidian-tldraw-bridge"
        self.assertEqual(json.loads((package/"plugin.json").read_text(encoding="utf-8"))["name"],"obsidian-tldraw-bridge")
        with tempfile.TemporaryDirectory() as tmp:
            target=Path(tmp)/"plugin"
            shutil.copytree(package,target)
            cli=target/"skills/obsidian-tldraw/scripts/bridge.py"
            proc=subprocess.run([sys.executable,str(cli),"--help"],capture_output=True,text=True,cwd=tmp)
            self.assertEqual(proc.returncode,0,proc.stderr)
            self.assertIn("--vault",proc.stdout)

    def test_skill_metadata_and_references(self):
        skill=ROOT/"integrations/codex/skills/obsidian-tldraw"
        text=(skill/"SKILL.md").read_text(encoding="utf-8")
        self.assertTrue(text.startswith("---\n"))
        metadata=text.split("---",2)[1]
        self.assertIn("name: obsidian-tldraw",metadata)
        self.assertIn("description:",metadata)
        self.assertTrue((skill/"references/operations.md").is_file())
        marketplace=json.loads((ROOT/".agents/plugins/marketplace.json").read_text(encoding="utf-8"))
        for entry in marketplace["plugins"]:
            self.assertTrue((ROOT/entry["source"]["path"]/"plugin.json").is_file())

    def test_skill_local_references_resolve_in_both_distributions(self):
        # Walk from the actual entrypoint, checking transitive references after
        # copying each distribution out of the checkout. Repository-only links
        # must not accidentally make an installed Skill appear self-contained.
        source=ROOT/"integrations/codex/skills/obsidian-tldraw"
        plugin=ROOT/"plugins/obsidian-tldraw-bridge/skills/obsidian-tldraw"
        for origin in (source, plugin):
            with self.subTest(origin=origin), tempfile.TemporaryDirectory() as tmp:
                skill=Path(tmp)/"skill"
                shutil.copytree(origin, skill)
                pending=[skill/"SKILL.md"]
                visited=set()
                while pending:
                    document=pending.pop()
                    if document in visited:
                        continue
                    visited.add(document)
                    for linked, fragment in local_links(document):
                        self.assertIn(skill.resolve(), linked.parents,
                                      f"Reference escapes Skill: {document}: {linked}")
                        self.assertTrue(linked.is_file(),
                                        f"Missing reference: {document}: {linked}")
                        if linked.suffix == ".md":
                            if fragment:
                                self.assertIn(fragment, heading_ids(linked), f"{document} -> {linked}")
                            pending.append(linked)
                documents={p.resolve() for p in (skill/"references").rglob("*.md")}
                self.assertFalse(documents-visited,
                                 f"References unreachable from SKILL.md: {documents-visited}")

    def test_skill_routes_edits_and_specialized_operations_separately(self):
        skill = ROOT / "integrations/codex/skills/obsidian-tldraw"
        direct = {path for path, _ in local_links(skill / "SKILL.md")}
        core = skill / "references/operations.md"
        self.assertIn(core, direct)
        required = {"observe-before-editing", "apply-named-operations", "text-formatting",
                    "apply-with-a-preview", "exact-records-by-type", "results-and-failure-recovery"}
        core_ids = heading_ids(core)
        self.assertFalse(required - core_ids)
        topics = {
            "connection": {"vault-enumeration", "cli-discovery-and-connection-diagnostics",
                           "cli-connection-failures-in-codex"},
            "sessions": {"session-lifecycle", "show-a-shape-in-obsidian"},
            "markdown-body": {"markdown-body-edits"},
            "styles": {"style-discovery"},
            "images": {"image-insertion"},
            "preview": {"image-preview", "page-selection-and-multiple-views"},
            "scripting": {"advanced-sdk-access", "script-results"},
            "evaluation": {"evaluation-files"},
        }
        for topic, expected in topics.items():
            with self.subTest(topic=topic):
                guide = core.parent / "operations" / (topic + ".md")
                self.assertIn(guide, direct)
                self.assertFalse(expected - heading_ids(guide))
                self.assertFalse(expected & core_ids)

    def test_repository_links_to_operation_guides(self):
        for document in [ROOT / "README.md", *(ROOT / "docs").glob("*.md")]:
            for linked, fragment in local_links(document):
                if "/references/operations" not in linked.as_posix():
                    continue
                self.assertTrue(linked.is_file(), f"{document} -> {linked}")
                if fragment:
                    self.assertIn(fragment, heading_ids(linked), f"{document} -> {linked}")

class BuildMetadataTest(unittest.TestCase):
    def prepare_fixture(self, root):
        for directory in ('scripts', 'src/runtime', 'integrations/codex/skills/obsidian-tldraw/references'):
            (root/directory).mkdir(parents=True, exist_ok=True)
        for script in ('build_plugin.py', 'build_skill.py', 'skill_bundle.py'):
            shutil.copy(ROOT/'scripts'/script, root/'scripts'/script)
        (root/'bridge.py').write_text('# Example CLI 日本語\n', encoding='utf-8')
        (root/'src/runtime/bridge.cjs').write_text('// Example runtime 日本語\n', encoding='utf-8')
        skill=root/'integrations/codex/skills/obsidian-tldraw'
        (skill/'SKILL.md').write_text('# Example skill 日本語\n', encoding='utf-8')
        (skill/'references/operations.md').write_text('# Example operations 日本語\n', encoding='utf-8')
        for directory in (root/'src', root/'src/runtime', skill, skill/'references'):
            (directory/'.DS_Store').write_bytes(b'source metadata')

    def run_builder(self, root, script, *args):
        return subprocess.run([sys.executable, str(root/'scripts'/script), *args],
                              capture_output=True, text=True, cwd=root)

    def test_builders_can_run_as_modules(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.prepare_fixture(root)
            for module, output in (
                ('scripts.build_plugin', 'plugins/obsidian-tldraw-bridge/plugin.json'),
                ('scripts.build_skill', 'dist/obsidian-tldraw/SKILL.md'),
            ):
                with self.subTest(module=module):
                    built = subprocess.run([sys.executable, '-m', module], cwd=root,
                                           capture_output=True, text=True)
                    self.assertEqual(built.returncode, 0, built.stderr)
                    self.assertTrue((root / output).is_file())

    def test_plugin_build_and_check_ignore_metadata_but_detect_source_changes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            self.prepare_fixture(root)
            built=self.run_builder(root, 'build_plugin.py')
            self.assertEqual(built.returncode, 0, built.stderr)
            package=root/'plugins/obsidian-tldraw-bridge'
            manifest=(package/'plugin.json').read_bytes()
            self.assertNotIn(b'\r', manifest)
            self.assertTrue(manifest.endswith(b'\n'))
            self.assertEqual(json.loads(manifest.decode('utf-8'))['name'], 'obsidian-tldraw-bridge')
            for source, target in ((root/'bridge.py', package/'skills/obsidian-tldraw/scripts/bridge.py'),
                                   (root/'src/runtime/bridge.cjs', package/'skills/obsidian-tldraw/scripts/src/runtime/bridge.cjs'),
                                   (root/'integrations/codex/skills/obsidian-tldraw/SKILL.md', package/'skills/obsidian-tldraw/SKILL.md')):
                self.assertEqual(target.read_bytes(), source.read_bytes())
            self.assertEqual(list(package.rglob('.DS_Store')), [])
            for directory in (package, package/'skills/obsidian-tldraw/scripts/src/runtime'):
                (directory/'.DS_Store').write_bytes(b'different output metadata')
            checked=self.run_builder(root, 'build_plugin.py', '--check')
            self.assertEqual(checked.returncode, 0, checked.stderr)
            self.assertEqual((root/'src/.DS_Store').read_bytes(), b'source metadata')
            (root/'src/runtime/bridge.cjs').write_text('// Updated runtime 日本語\n', encoding='utf-8')
            stale=self.run_builder(root, 'build_plugin.py', '--check')
            self.assertNotEqual(stale.returncode, 0)
            self.assertIn('Plugin package is stale', stale.stderr)

    def test_standalone_skill_build_excludes_metadata_recursively(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            self.prepare_fixture(root)
            built=self.run_builder(root, 'build_skill.py')
            self.assertEqual(built.returncode, 0, built.stderr)
            skill=root/'dist/obsidian-tldraw'
            self.assertEqual(list(skill.rglob('.DS_Store')), [])
            self.assertTrue((skill/'SKILL.md').is_file())
            self.assertEqual((skill/'scripts/src/runtime/bridge.cjs').read_bytes(),
                             (root/'src/runtime/bridge.cjs').read_bytes())
            self.assertEqual((skill/'SKILL.md').read_bytes(),
                             (root/'integrations/codex/skills/obsidian-tldraw/SKILL.md').read_bytes())
            self.assertEqual((root/'src/.DS_Store').read_bytes(), b'source metadata')
