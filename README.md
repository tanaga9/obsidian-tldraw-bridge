# Obsidian Tldraw Bridge

Ask an AI agent to create or revise a diagram, then open the same note in Obsidian and keep drawing with your usual tldraw tools. For example, after the agent lays out a workflow, you can rename a step or drag it to make room for another. Arrows bound to that step follow it when it moves.

The editable drawing lives in your vault. You can export a preview to share and return to the note for the next change. The bridge provides a CLI and a Codex plugin with a bundled Skill. Both work with your existing Obsidian tldraw plugin as installed.

![Architecture: The agent launches the official Obsidian CLI, which loads the bridge runtime inside running Obsidian Desktop. Its dedicated Editor and the GUI synchronize through the existing tldraw plugin; Markdown is saved in the vault.](docs/diagrams/architecture.webp)

## Setup and usage

In the Codex desktop app, open the plugin browser and install **Obsidian Tldraw Bridge** from the **Obsidian Tldraw Bridge** marketplace. The plugin bundles the Skill and bridge code; no manual clone, build, or Python package installation is needed.

For first-time access, register the GitHub marketplace once, then return to the app to install:

```sh
codex plugin marketplace add tanaga9/obsidian-tldraw-bridge
```

See the [official marketplace guide](https://developers.openai.com/plugins/build/plugins#add-a-marketplace-from-the-cli).

macOS is the primary target; Windows support is also available.

Prerequisites:

- Obsidian Desktop is installed and running with the target vault open.
- The Obsidian **tldraw** plugin is installed and enabled in that vault.
- Obsidian's official CLI is enabled and available on the same computer.
- Python 3.9.6+ is available. Codex checks it before running the bridge.

Tested with tldraw 1.31.0, 1.32.0 and 1.35.1. Other versions are allowed; the bridge checks required APIs at runtime and reports any missing functionality.

Tell Codex the vault, diagram, and desired change. For example:

> Create "Drawings/project-plan.md" in the Documents vault and draw a project schedule.

The bridge synchronizes edits through the existing plugin and verifies persistence. Revision checks detect conflicts without locking human editing. Bridge and GUI Editors have separate Undo histories.

For local Codex projects focused on a vault, we recommend using the main target
vault as the primary folder. A vault can also be a secondary folder or outside
the project's folders. Prefer one usual target and declare it as the default to
make target selection clearer.

To customize drawing or image export behavior, use the conversation or guidance
the agent loads. Selecting a vault does not automatically load its `AGENTS.md`.

![Agent instruction scope: workspace instructions inform the agent; Bridge edits the selected vault. External vault instructions can be read separately when needed.](docs/diagrams/agent-instruction-scope.webp)

See [agent instruction scope](docs/agent-instructions.md) for path examples and
sample export instructions.

### Use with Obsidian Connectors

[Obsidian Connectors](https://obsidian.md/help/connectors) are optional. Their
Skills can search and read source notes, edit ordinary Markdown, and work with
Bases (`.base`) and Obsidian Canvas (`.canvas`). Use the bridge for the drawing
inside a tldraw note. For prose in that same note, use the bridge's
[Markdown body workflow](integrations/codex/skills/obsidian-tldraw/references/operations/markdown-body.md#markdown-body-edits).
When combining tools, give Codex the vault name and the vault-relative path of
the target drawing.

### Preview gallery in Obsidian Bases

Use a Cards view to browse tldraw notes. Each card represents a note.
To give a note a cover, point its optional `tldraw-preview` property at an
exported image in the vault that represents the note's subject:

```yaml
tldraw-preview: "[[docs/diagrams/architecture.webp]]"
```

An agent can maintain this link when an existing export makes a suitable cover.
The property is optional. This minimal Base lists all tldraw notes and uses the
linked image as the cover when available.

```yaml
filters:
  and:
    - note["tldraw-file"] == true
views:
  - type: cards
    name: Gallery
    order:
      - file.name
    image: note.tldraw-preview
```

For a working example, see [Tldraw Gallery.base](Tldraw%20Gallery.base).

Set `tldraw-preview` with the Obsidian CLI after the bridge saves the drawing
and exports the WebP and the note's editors and bridge session are closed.

> In the Documents vault, find the launch meeting notes, update the dependency
> diagram in `Drawings/launch.md`, and export a WebP beside the note. Use it as
> the cover in the tldraw gallery.

## Diagramming guide design

The Skill distills design knowledge into practical drawing guidance. Normal use follows a check–revise loop through saved delivery; maintainers improve the guidance through selected cases and evidence.

![Diagramming guide design system: design knowledge informs the distributed Skill, which supports the drawing workflow; separate maintenance feeds lessons back into the guidance.](docs/diagrams/diagramming-guide-design-system.webp)

See the [design explanation](docs/diagramming-guide-design-system.md) and [editable Obsidian tldraw note](docs/diagrams/diagramming-guide-design-system.md).

The [editable affinity diagram](docs/diagrams/affinity-diagram.md) uses six
native sticky notes to sort observations from a release retrospective. Open it
in Obsidian to move a note, rename a cluster, or duplicate a note and edit its
text. See the [board preview](docs/diagrams/affinity-diagram.webp).

## Documentation

- [Agent instruction scope](docs/agent-instructions.md): workspace and vault paths, instruction loading, and export preferences.
- [CLI reference](docs/cli.md): commands, note creation, connection settings, and sessions.
- [Python API](docs/api.md): shared interface for programmatic callers and future adapters.
- [Operations and recovery](integrations/codex/skills/obsidian-tldraw/references/operations.md) covers observation, named edits, results, and retries. See [SDK scripts](integrations/codex/skills/obsidian-tldraw/references/operations/scripting.md) for custom edits.
- [Diagramming guidance](integrations/codex/skills/obsidian-tldraw/references/diagramming/index.md): diagram selection and drawing conventions.
- [tldraw overview](docs/tldraw-overview.md): apps, SDK, formats, tool comparisons, and AI editing.
- [Skill knowledge map](docs/skill-knowledge-map.md): bundled drawing guidance and when Codex consults it.
- [Development and distribution](docs/development.md): builds, local marketplace registration, and standalone Skill packaging.
- [Testing](docs/testing.md) and [known limitations](docs/known-limitations.md): verification and runtime boundaries.

## Compatibility

CLI/API/JSON interfaces and CI may change without notice or a deprecation period. Contributors and agents may make breaking changes within the task's scope without separate compatibility approval. Use the documentation shipped with the current version; see the [compatibility policy](docs/development.md#compatibility-policy).

### Planning large freehand drawings

`python3 bridge.py freehand-plan --input strokes.json` validates the entire drawing and outputs ordered, size-limited `passes` without connecting to Obsidian. Apply each returned pass separately with `freehand`, a unique request ID, and the revision returned by the previous saved edit. The manifest provides pass indexes, counts and SHA-256 hashes to identify inputs; record the request ID and saved revision for each applied pass. A hash alone does not prove application. The passes are not atomic. On failure or an uncertain result, stop and inspect the request status before continuing; do not replay a completed edit.

When receipt capacity is reached, the error includes retained status counts and releasable IDs. Inspect each request before explicitly forgetting it: forgotten IDs lose replay protection.

### Markdown prose above the drawing

`create <path> --body-input <body.txt>` optionally sets initial prose before opening the editor.

`markdown-body <path>` reads the prose and returns a whole-file `fileHash`.
`markdown-body-update <path> --file-hash <hash> --input <body.txt>` replaces
that prose while preserving frontmatter and drawing data. Nonempty body input
must end with a newline. The update uses `vault.process`, rejects a stale hash,
and refuses notes with open editors, active bridge sessions or tldraw stores; the error identifies the blockers.
It does not lock out external writers or editors opened later; inspect the file
and request status after an uncertain outcome. Body hashes are not drawing-save
or preview evidence.
