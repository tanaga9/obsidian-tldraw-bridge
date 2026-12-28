# CLI reference

The CLI adapts the shared [Python API](api.md). Agents use the bundled Skill;
no separate CLI installation is needed. Interfaces may change without notice;
use this version's `--help` and [compatibility policy](development.md#compatibility-policy).

## Example

Run from the repository root with the selected Python 3.9.6+ environment.
Examples target macOS and use `python3`; use the selected environment's absolute
interpreter path when needed. On Windows, substitute a verified Python 3.9.6+
command such as `python` or `py -3`; in PowerShell, invoke a quoted interpreter
path with `&`. Create a note, then observe its revision and page:

```sh
python3 bridge.py --vault Documents doctor
python3 bridge.py --vault Documents capabilities
python3 bridge.py --vault Documents --request-id create-example create 'Drawings/example.md'
python3 bridge.py --vault Documents observe 'Drawings/example.md'
python3 bridge.py --vault Documents style-spec 'Drawings/example.md' --shape-type geo
```

Substitute the observed revision and `currentPageId` below. Use the returned path
if creation chose a unique filename.

Save the operations as a UTF-8 file named `operations.json` (a UTF-8 BOM is also
accepted). Using a file avoids shell-specific multiline quoting:

```json
[{"op":"createShapes","shapes":[
  {"id":"shape:bridge-example","type":"geo","x":100,"y":100,
   "props":{"geo":"rectangle","w":240,"h":120,"color":"blue","fill":"solid"}}
]}]
```

```sh
python3 bridge.py --vault Documents --request-id edit-example apply 'Drawings/example.md' --revision '<revision-from-observe>' --page-id '<currentPageId>' --input operations.json
python3 bridge.py --vault Documents preview 'Drawings/example.md' --output example.webp
python3 bridge.py --vault Documents close 'Drawings/example.md'
```

Preview output paths are local filesystem paths, resolved against the process's
working directory; their parent directory must exist. They are separate from
vault-relative diagram paths.

Omit `--vault` for `vaults` and `freehand-plan`. All other commands require a registered vault name or ID.
Diagram paths are vault-relative `.md` paths. For commands that accept `--input`, pass `--input -` to read from standard input.
For `create`, use `--body-input -` to read the new note’s initial prose from standard input.
Results use compact, single-line JSON. Handled errors use the same format on
standard error with exit code 1. Add `--pretty` before or after the command
for two-space indentation.

`open <path>` returns session details including `path`, `revision`, and
`currentPageId`. Use `open <path> --full` to also return all document `records`.
For an existing session, `observe` reads the current page and `state` retrieves
exact records. The revision always covers the entire document.

## Show a shape in Obsidian

After opening or creating a bridge session, use a shape ID from `observe` or
`state`:

```sh
python3 bridge.py --vault Documents reveal 'Drawings/example.md' --shape-id shape:bridge-example
```

`reveal` activates or opens the drawing tab, switches the GUI to the shape's
page, and zooms to the part of the shape visible within its parent frames.
`visibleBoundsInView` reports whether that part fits in the viewport. It can
be false at minimum zoom. The drawing and bridge session's current page stay
as they were. Use it when handing
off a specific area for review. A missing shape fails before opening a tab.
If the GUI camera is locked, unlock zoom in the drawing and retry. Failures
after opening or activating a tab begins include `details.revealProgress` with
the path, shape ID, and last GUI stage reached.

## Choosing a vault

List registered vaults and their on-disk tldraw installation status without
selecting or opening any vault:

```sh
python3 bridge.py vaults
```

The JSON `vaults` array preserves each registration's `name` and absolute `path`,
including duplicate names. Each entry adds a `tldraw` object:

```json
{"status":"installed","version":"1.32.0","enabled":true,"configDir":"/path/to/vault/.obsidian","source":"filesystem"}
```

`status` is `installed` (valid tldraw manifest and main.js present),
`not_installed` (no plugin folder in the inspected configuration), `incomplete`
(missing/invalid installation files), or `unknown` (unavailable paths/permissions).
`reason` explains incomplete/unknown results. `enabled` separately reads
`community-plugins.json`: true/false means listed/not listed; null plus
`enabledReason` means it could not be read or parsed. A missing activation file
means false. If the vault/config folder itself cannot be inspected, enabled is
null and `reason` explains why. This reports saved configuration, not whether a
plugin is loaded, trusted, or compatible; use `doctor` on a selected vault for that.

The default inspected configuration folder is `.obsidian`. Alternate configuration
folders are explicit: `python3 bridge.py vaults --config-dir .custom` inspects that
folder in each listed vault. The command does not discover which configuration
folder a running Obsidian window uses. It never loads plugin code or writes files.
`--obsidian`/`OBSIDIAN_CLI` and `--timeout` also work; `--vault` and `--request-id`
are rejected for this read-only global command. A failed official CLI enumeration
returns `VAULT_DISCOVERY_FAILED`, not an empty successful list. Individual vault
inspection failures remain in the list without hiding other vaults.

Enumeration uses the [official Obsidian CLI](https://obsidian.md/help/cli#vaults)
`vaults verbose` command. Use it directly for connection diagnostics if needed:

```sh
obsidian vaults verbose
```

Pass a registered name or ID to `--vault` for subsequent operations; filesystem
paths are rejected. Match a supplied path to its registered entry. This command
lists registered vaults rather than searching the filesystem for every vault.

When multiple vaults exist and the target is at all uncertain, agents must ask
before running vault-scoped commands. Offer candidates ordered by estimated
likelihood, with distinguishing paths; wait for the user's selection. An active
vault or a high-ranked candidate does not replace confirmation. Reuse an explicit
choice for the same task. If discovery fails, ask rather than guessing.

## Commands and contracts

[Operations and recovery](../integrations/codex/skills/obsidian-tldraw/references/operations.md)
is the canonical reference for input schemas, observation, pagination, coordinates,
result fields, errors, persistence, and request-ID recovery. For `batch` and
`script`, see [SDK access and script results](../integrations/codex/skills/obsidian-tldraw/references/operations/scripting.md).

| Purpose | CLI usage |
| --- | --- |
| Vaults and tldraw status | `vaults [--config-dir <folder-name>]`; no `--vault` |
| Read note prose | `markdown-body <path>` returns the body and whole-file SHA-256 hash. |
| Update note prose | `markdown-body-update <path> --file-hash <hash> --input <file>` requires all editors and bridge sessions for that note to be closed. See [Markdown body edits](../integrations/codex/skills/obsidian-tldraw/references/operations/markdown-body.md#markdown-body-edits). |
| Installed style specification | `style-spec <path> --shape-type <type>`; the document must already be open |
| Survey the current page | `observe <path> --summary` for shape IDs, types, page bounds, available text and connections |
| Observe shapes | `observe <path> [--ids <id> ... \| --bounds X Y W H] [--limit N]`; continue with `--offset N --revision <revision> --page-id <currentPageId>` |
| Exact selected text formatting | `observe <path> --ids <id> ... --rich-text` |
| Partial text formatting | `format-text <path> --revision <revision> --shape-id <id> --text <phrase> --bold --highlight`; use `--italic`, `--code`, or `--no-<mark>` as needed; repeated phrases require `--occurrence N` |
| Bullet lists | `format-text <path> --revision <revision> --shape-id <id> --list bullet` (or `none`) |
| Full records | `state <path> [--record-type shape\|binding\|page\|asset]`; add `--full` to `apply`, `batch`, `script`, or `freehand` for full edit results |
| Edit, save and export | `apply <path> --revision <revision> --page-id <page> --input <file> --preview-output <absolute-image-path>`; optional `--preview-ids`, `--preview-bounds`, `--preview-scale`, `--preview-format`, `--preview-quality` |
| Plan freehand passes offline | `freehand-plan --input <file>` validates strokes and returns ordered passes with hashes. Omit `--vault` and `--request-id`. |
| Freehand drawing | `freehand <path> --revision <revision> --input <file>`; see [drawing input](../integrations/codex/skills/obsidian-tldraw/references/freehand.md) |
| Inspect an image | `image-info --file <image> [--max-dimension N --format webp --quality Q]` |
| Insert PNG/WebP/JPEG | `insert-image <path> --revision <revision> --file <image> [--x X --y Y --width W --height H]` |
| PNG/WebP preview | `preview <path> --output <image> [--page-id <page>] [--format png\|webp] [--quality <0–1>] [--part <part> \| --ids <id> ...] [--scale <number>]`; WebP and scale 1 are defaults, maximum scale 4 |
| Multiple previews | `preview-many <path> --input <outputs.json> [--revision <revision>]`; exports 1–32 views of one saved revision |
| Check persistence | `saved <path>` |
| Inspect/release a receipt | `status <request-id>` / `forget <request-id>` |

`--summary` supports the same filters and pagination as ordinary observation.
It preserves page metadata, bindings and truncation flags. For known targets,
request details directly. To inspect a summary result before editing, pin the
detail read to the same revision and page. For example, substitute the returned
ID, revision and page ID in the second command.

```sh
python3 bridge.py --vault Documents observe 'Drawings/example.md' --summary
python3 bridge.py --vault Documents observe 'Drawings/example.md' --ids shape:example --revision '<revision>' --page-id '<currentPageId>'
```

Use the detailed result's parent-local `localPosition` for moves. Add
`--rich-text` to a detail read for exact formatting. It excludes `--summary`.

Use a fresh global `--request-id` for each consequential edit. After a timeout,
inspect its status or repeat the identical request with the same ID. Release
completed receipts with `forget`; explicit IDs occupy the 128-receipt capacity
until forgotten or Obsidian restarts.

The loader keeps the original input for replay checks. Its dispatch and poll
responses omit the top-level `request` field, so polling does not repeatedly
transfer large inputs such as image data. Results and failure details are
returned intact, including any nested fields named `request`.

`format-text` compiles to one ordinary `apply` request, including revision/page
checks, rollback, saving, retained replay, `--full`, and the same `--preview-*`
options. It preserves formatting outside the matched phrase. List conversion
applies to the whole label and supports paragraphs/simple bullet lists only.
The `apply` operation `separateArrowLabel` transfers rich text with an explicit
position and width, preserving character size and arrow bindings. The independent
label requires coordinated repositioning when the arrow moves. See the canonical
[text operation contract](../integrations/codex/skills/obsidian-tldraw/references/operations.md#text-formatting).

`saved` and edit `persistence` return the document `revision` verified against
Markdown, alongside `saved`, `path`, and `bytes`.

`script` returns `scriptResult` in both normal and `--full` output, beside the
change summary and persistence result. `return {value:42}` yields
`{"hasValue":true,"value":{"value":42}}`. JSON data is validated and detached
inside the Store rollback transaction, with limits of 64 KiB UTF-8 and 32 nested
containers. Invalid/oversized results fail with Store restoration. See
[script results](../integrations/codex/skills/obsidian-tldraw/references/operations/scripting.md#script-results)
for type restrictions, retained results, and failure recovery.

## Note creation

`create <path.md>` uses the plugin's current frontmatter, tags, and serialization
settings, creates parent folders as needed, and opens a bridge session.
It reuses a live GUI Editor for initialization; a new GUI tab is needed only
when no live Editor is available.
No revision is required. The result includes `created`, `path`, `requestedPath`,
`currentPageId`, `revision`, records, and `persistence`; use its actual path and revision.

Existing files or folders are rejected. A concurrent name collision may make the
plugin choose a unique filename. Use `open <path>` for existing notes. If initialization
fails after creation, inspect the receipt before continuing. The bridge keeps
the note. Follow `details.recovery` and do not repeat `create`.

### Why did creation fail if the note already exists?

In the reported failure, `create` had written the note and its Markdown body.
Opening the editor failed while Obsidian was reindexing the file. The bridge
now waits until the plugin recognizes the note and reads the latest Markdown
before it registers the editor. The error code `CREATE_INCOMPLETE` tells you
the bridge got past file creation. Check the receipt for the retained path
and the underlying error. [Create and open implementation](../src/obsidian_tldraw_bridge/runtime/bridge.cjs)

![Opening the saved note too early caused the original failure. The corrected flow waits for indexing. An invalid body stops before writing. If the note is renamed during the wait, the file and body remain at the reported path.](diagrams/note-creation-recovery.webp)

Follow `inventory.md` across the top of the [editable diagram](diagrams/note-creation-recovery.md).
The two branches show how the stopping point determines the recovery action.

| What happened to the request? | What can you conclude? | What do you do next? |
| --- | --- | --- |
| The supplied nonempty body is missing its final newline. | Input validation stopped this request before it created a file. | Add the final newline and submit the corrected request with a fresh request ID. |
| The user renames `inventory.md` after the body is saved, while the bridge waits for indexing. | The renamed file retains its body. The bridge stops before registering an editor at the old path. | Inspect the path and cause in the `CREATE_INCOMPLETE` receipt. Use `open` and then `saved` on the reported path. Use `markdown-body` to check the retained prose. |

If a rename happens later, during save verification, the session already exists.
Use `state` with `details.sessionPath` to preserve its records. The note's current
path in `details.path` may differ. Opening it there would conflict with the original
session. Verify the note's identity before continuing. If the same note returns
to the session path, use `saved` to check it again.

The [input validation test](../tests/runtime.test.cjs#L853-L858)
checks that no file was created. The [early rename test](../tests/runtime.test.cjs#L794-L835)
checks the reported path, retained body, and reopening. The [late rename test](../tests/runtime.test.cjs#L1922)
checks recovery through the original session. If a request merely
times out, inspect `status <request-id>` before drawing either conclusion.

## Image insertion

Inspect an image's size before inserting it (Obsidian must be running; no
diagram session or revision is needed):

```sh
python3 bridge.py --vault Documents image-info --file '/path/to/photo.png'
python3 bridge.py --vault Documents image-info --file '/path/to/photo.png' --max-dimension 1600 --format webp --quality 0.85
```

The report contains `source` and `output` MIME types, pixel dimensions and byte
counts, plus `output.dataUrlBytes`: the embedded data URL's exact byte count,
excluding surrounding Markdown/JSON. Processing is performed in memory without
editing a note or writing a converted file. Then open the diagram and insert
with its observed revision and the same processing options if desired:

```sh
python3 bridge.py --vault Documents --request-id insert-photo insert-image 'Drawings/example.md' --revision '<revision-from-observe>' --file '/path/to/photo.webp' --x 80 --y 120 --width 480
```

`--file` accepts local PNG, WebP and JPEG (`.jpg` / `.jpeg`); actual bytes determine
the format. Original bytes are preserved by default. These options are explicit:

- `--max-dimension N` shrinks pixels to fit within an N-pixel longest edge, without upscaling.
- `--format webp` re-encodes as WebP; `--quality Q` sets quality from 0 to 1 (default 0.85 when encoding WebP).
- `--max-bytes N` rejects output exceeding N image bytes **before** Base64 encoding. There is no default limit.

These options work with both commands. Reducing display `--width` or `--height`
alone does not reduce encoded pixels or file size. Resize without conversion
keeps the image format; re-encoding may discard image metadata. Animated images
can be embedded unchanged but cannot be resized or converted by this command.
Conversion does not guarantee smaller output; inspect the byte counts first.

The inserted data URL is stored in the note, so the original file can be moved
afterward. No attachment file is created and the source file is never modified.

Coordinates default to `(0, 0)` on the current page. `--parent-id <shape-id>`
places the image under a current-page shape (normally a frame); coordinates
then use that parent's local space. `--page-id` pins the current page.
Omitting both dimensions uses the decoded image's natural size; supplying one
preserves its aspect ratio. Supplying both sets the exact display dimensions.

The result includes `shapeId`, `assetId`, display `width`/`height`, `mimeType`, an
`image` report in the same format as `image-info`, and the
usual revision, change counts, and persistence result. `--shape-id` can assign
a new stable ID; an existing ID is rejected without replacing its shape.
`--full` includes document records. Use the same request ID and unchanged file
contents to recover an uncertain insertion without creating a duplicate.

The browser decodes the image before editing. Invalid images leave the document
unchanged, and revisions and page selection are checked again after decoding.

## Connection and sessions

Use `--obsidian <official-CLI-executable>` or `OBSIDIAN_CLI` to override
CLI discovery. The flag takes precedence; an invalid override fails without
silently selecting another installation. On macOS, discovery checks `obsidian`
and `obsidian-cli` on PATH, then
`/Applications/Obsidian.app/Contents/MacOS/obsidian-cli`. Legacy GUI registrations
select the CLI in the same app bundle.

On Windows, use `Obsidian.com`; an explicit `Obsidian.exe` is rejected. Discovery
uses PATH registrations and standard Windows installation locations.
See [CLI discovery and connection diagnostics](../integrations/codex/skills/obsidian-tldraw/references/operations/connection.md#cli-discovery-and-connection-diagnostics)
for the exact search order, diagnostic codes and timeout contract.

Run `doctor` before the first edit. It reports checks for the CLI executable,
evaluation connection, vault identity, plugin and runtime. Failures identify the
stage in `error.details.stage`. A connection error can also reflect restricted
local IPC permissions; it does not by itself prove the app is stopped. For
OS-specific commands and live checks, see [live test setup](testing.md#live-test-setup).

`doctor` and `capabilities` also report `pluginUpdate.latestKnownVersion` and
`pluginUpdate.available` for the installed Obsidian tldraw plugin. The latter is
true for an older stable version, false for an equal/newer stable version, or
null when comparison is unavailable (including prereleases). This uses the
release known to the bundled bridge, not an online check, and does not block
supported versions. The marketplace Skill uses it to mention an update in one
short sentence within a normal progress message, once per vault/version pair in
the chat, without waiting for confirmation.
If `doctor` fails with `TLDRAW_UNSUPPORTED`, `error.details` retains
`pluginVersion` and `pluginUpdate`, so the same aside can accompany the API error.

`--timeout` is a shared client wait budget, not cancellation in Obsidian. A
retained request may still run after the CLI process times out. Recover using
`status` and the same request ID before repeating an uncertain edit.

Multiple document sessions are supported. SDK initialization reuses a live GUI
Editor or opens one diagram tab when necessary. It does not restore focus or
reopen a tab closed by the user. If the tab closes before its Editor can be
captured, initialization stops; any newly created note is retained for recovery.
After initialization, GUI tabs may be closed or switched without ending the
bridge session. Showing a result in Obsidian is separate from creating or editing it.
Bridge and GUI Editors have separate Undo histories. Reopen sessions after an
Obsidian restart.

If an open note moves, disappears or is replaced, the bridge stops edits,
exports, `saved` and `close` with `DOCUMENT_PATH_CONFLICT`. Check the request
outcome and inspect `state <original-path>` for in-memory records and
`fileConflict.details`. A moved note may have a `currentPath` there. If the edit
was already applied, check the actual note before continuing and do not repeat
the edit. Returning the same file to its original path allows verification again.
Creating a new note at that path does not restore the session.

Drawing runtime source updates wait until all bridge sessions are explicitly
closed. While sessions remain, diagnostics and normal operations continue on the
existing runtime; `doctor.pendingUpdate` reports `reason: "open_sessions"` and
its document paths. Updating never saves, closes or reopens sessions automatically.
Explicit `close` still verifies persistence. After the last session closes, the
next new request loads the latest source; reopen documents explicitly when needed.
Retained request IDs remain deduplicated across replacements. An unreadable source
leaves the loaded runtime usable with `reason: "source_unavailable"` and an error
message. Changes to `loader.cjs` itself require restarting Obsidian.

Optional `python3 -m pip install .` exposes the `obsidian-tldraw` command.

## WebP preview

```sh
python3 bridge.py --vault Documents preview 'Drawings/example.md' --format webp --quality 0.9 --output example.webp
```

WebP is the default, at quality 0.9. Use `--format png` for lossless PNG output.
Use a matching `.webp` or `.png` extension (case insensitive) for all previews,
including `--preview-output`. A `.png` filename requires explicit PNG format.
The bridge rejects read-only files, symbolic links, files with multiple hard links
and non-regular files. Each successful export replaces its destination with a completed image
from the same directory. Choose existing image paths only for intended updates.

`--quality` accepts 0–1 for WebP
(including when `--format` is omitted) and is rejected with `--format png`.
Selection, bounds, scale, and revision checks work with both formats. The result
includes `format`, the captured `revision`, and `sha256` of the exported image
bytes. Output remains unchanged on render or revision failures.

Use `--page-id <page:ID>` to export a particular page while preserving the
selected page. Selectors and bounds apply to the exported page; the receipt
includes `pageId`. For exact record inspection, `state <path> --record-type shape`
excludes bindings, even when both records have `type: "arrow"`.

For multiple pages or views of the same saved document, save a JSON array as
`outputs.json`:

```json
[
  {"pageId":"page:en","ids":["shape:overview-en"],"output":"/absolute/path/overview.webp"},
  {"pageId":"page:ja","ids":["shape:overview-ja"],"output":"/absolute/path/overview.ja.webp"}
]
```

```sh
python3 bridge.py --vault Documents preview-many 'Drawings/example.md' --revision '<revision>' --input outputs.json
```

Use existing page/shape IDs and output directories. Within each directory,
choose names that differ after Unicode normalization and case conversion.
For example, `slide.png` and `SLIDE.PNG` conflict even on case-sensitive volumes.
The array accepts 1–32
standalone preview specifications; omit `pageId` to use the original selected
page. Success returns `revision`, matching `persistence`, and ordered `previews`.
All rendering and save checks finish before writing any file. Rendering, save,
and revision failures preserve outputs. A filesystem write failure can leave
earlier images updated. `PREVIEW_WRITE_FAILED` reports completed images and the failed
path. See [the output and recovery contract](../integrations/codex/skills/obsidian-tldraw/references/operations/preview.md#page-selection-and-multiple-views).

## Repeated local edits

Combine named edits, persistence verification and image export in one request:

```sh
python3 bridge.py --vault Documents --request-id revise-example-1 apply 'Drawings/example.md' --revision '<revision-from-observe>' --page-id '<currentPageId>' --input edits.json --preview-output /absolute/path/example.webp
```

Observe current targets and affected context first, then inspect the exported
image at its intended viewing size. Reuse the successful edit's persistence
receipt when it matches the inspected preview revision. Each new edit needs a
fresh request ID. Cached IDs and prior images do not establish the current state.

Use `--preview-bounds X Y W H` for a crop including surrounding shapes, or
`--preview-ids <id> ...` to export only selected shapes. Include affected
connections and context; widen the review if the change propagates. Format,
quality and scale follow standalone preview semantics. Options are validated
before editing; selectors resolve after editing and can include new shapes.

Success adds `preview` to the edit result. Saving failures skip export. If export
fails after saving, `EDIT_PREVIEW_FAILED` reports `applied` and preserves the
saved edit in `details.result`; inspect the current state and export separately
instead of reapplying. Replay with the same retained ID returns the original
result/failure without editing or exporting again. See the canonical
[contract](../integrations/codex/skills/obsidian-tldraw/references/operations.md#apply-with-a-preview).

## Multilingual diagrams

`language-status <path> [--diagram-id <id>]` inspects registered language pages
without edits or translation. `language-checkpoint <path> --revision <revision>
--input <file>` records an explicitly reviewed pair after reflection or layout
inspection; it never translates or creates pages. Both use the shared API.
See [multilingual workflow](multilingual.md) for JSON fields, statuses, and the
repository-only, read-only commit reviewer.
