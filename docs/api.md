# Agent operation API

The shared Python interface in `src/obsidian_tldraw_bridge/api.py` powers the CLI.
Reuse it for other adapters so validation, revisions, retries, and persistence
follow the same contract. No MCP server or HTTP listener is provided.

## Python usage

```python
from obsidian_tldraw_bridge.api import Bridge, list_vaults
from obsidian_tldraw_bridge.obsidian import BridgeError

vaults = list_vaults()  # No vault selection, Editor, or plugin execution.
bridge = Bridge("Documents")
bridge.call("open", {"path": "Drawings/example.md"})
view = bridge.call("observe", {"path": "Drawings/example.md", "limit": 100})
result = bridge.call("apply", {
    "path": view["path"],
    "revision": view["revision"],
    "pageId": view["currentPageId"],
    "operations": [{"op": "updateShapes", "shapes": [
        {"id": "shape:example", "type": "geo", "props": {"color": "blue"}}
    ]}],
}, request_id="unique-edit-id")
receipt = bridge.status("unique-edit-id")
bridge.forget("unique-edit-id")
```

The example assumes `shape:example` exists; use an observed shape's ID and type.
Choose a fresh request ID per intended edit and reuse it only with identical arguments.

## Interface

- `list_vaults(executable=None, timeout=30, config_dir=".obsidian")` lists registered
  vault names/paths and filesystem tldraw status without selecting a vault.
  `tldraw.status` distinguishes installed, not_installed, incomplete and unknown;
  `version`, `enabled`, `configDir` and diagnostic reasons describe the inspected
  configuration. `enabled` describes saved activation settings, not runtime load.
  Alternative config folder names are explicit. See [vault discovery](cli.md#choosing-a-vault).
  This is a module function, separate from vault-scoped `Bridge.call` actions.
- `Bridge(vault)` selects the vault; transport initialization is lazy.
- `doctor` and `capabilities` include `pluginUpdate: {latestKnownVersion, available}`.
  This compares the installed plugin with the package's known stable release,
  independently of tested versions or API support. `available` is true for older
  stable versions, false for equal/newer versions, and null for missing or
  unrecognized versions (including prereleases). No online lookup is performed.
  A `doctor` failure with `TLDRAW_UNSUPPORTED` retains `pluginVersion` and
  `pluginUpdate` in its error details for the same advisory use.
- `call(action, args, request_id=None)` returns a JSON-compatible result. Actions
  include `capabilities`, `style-spec`, `doctor`, `create`, `markdown-body`, `markdown-body-update`, `open`, `reveal`, `observe`, `state`, `apply`,
  `batch`, `script`, `language-status`, `language-checkpoint`, `freehand`, `image-info`, `insert-image`, `saved`, `preview`, `preview-many`, and `close`.
- `open` returns session details including `path`, `currentPageId`, and the
  whole-document `revision`. Pass `{"path": "Drawings/example.md", "full": True}`
  to include all document `records` on initial open or session reuse.
  `create` still includes records by default.
- On `CREATE_INCOMPLETE`, inspect `details.cause` and `details.recovery`.
  If `details.sessionPath` exists, pass it to `state` to recover the registered
  editor's records. A rename can make this differ from `details.path`.
- `markdown-body` takes `{path}` and returns `{path, body, fileHash}`. To replace the prose, close the note’s editors and bridge session, then call `markdown-body-update` with `{path, body, fileHash}` using the hash from the read. A nonempty `body` must end with a newline (for example, `"Example\n"`). On `BODY_CONFLICT`, read the current body and reconcile the changes before submitting another update.
- `reveal` takes `{path, shapeId}` for an open session and returns
  `{path, shapeId, pageId, visibleBoundsInView}`. It opens or activates the GUI
  tab and zooms to the target. `visibleBoundsInView` checks the bounds after
  clipping by ancestor frames. Failures after GUI changes begin report outcome
  `unknown` and `details.revealProgress`. See [Show a shape in Obsidian](cli.md#show-a-shape-in-obsidian).
- `observe` accepts `summary: true` to limit each shape to `id`, `type`, page-space
  `bounds` and, when available, `text` and `textTruncated`. Filters, pagination,
  bindings and page metadata are unchanged. For detail reads, pass the returned
  `revision` and `currentPageId` as `revision` and `pageId` with the desired `ids`.
  `summary` and `includeRichText` are mutually exclusive boolean options listed in
  `capabilities.observationOptions`.
- `state` accepts optional `recordType` to filter `records` by a registered document
  `typeName`, such as `shape`, `binding`, or `page`. Its revision still covers the
  whole document. A shape and binding can share `type: "arrow"`; use `typeName`
  to distinguish them. Unknown record types fail rather than silently returning none.
- A change to an open note's path or file identity raises `DOCUMENT_PATH_CONFLICT`
  on edits, exports, save checks and close. Check `details.reason` (`moved`,
  `missing`, or `replaced`), `details.path` and `details.currentPath` (nullable).
  The outcome is `not_applied` before mutation or `applied` if detected while
  verifying an edit. Preserve in-memory records with `state` at the old path.
  Its optional `fileConflict` flags a recovery snapshot without synchronization.
- `style-spec` takes `path` and `shapeType` for an already-open document. It
  reports installed style enums, separate SDK/shape defaults and current creation
  styles with per-field availability/source; it does not edit or save the note.
- `script` returns `scriptResult` beside changes and persistence in compact/full
  output. JSON results are detached and validated inside the rollback transaction
  (64 KiB UTF-8, container depth 32). No return is `{"hasValue":false}`; null is
  `{"hasValue":true,"value":null}`. Invalid results restore Store changes.
  See [script results](../integrations/codex/skills/obsidian-tldraw/references/operations/scripting.md#script-results)
  for allowed types, errors, and persistence-failure recovery.
- `apply` optionally accepts `preview: {output, ids?, bounds?, scale?, format?, quality?}`.
  It verifies the saved edit, then exports that revision in the same request.
  Success adds a normal `preview` receipt whose revision matches both the edit
  and persistence receipt. Visual inspection is still required. Export failure
  after saving raises `EDIT_PREVIEW_FAILED` with outcome `applied`, saved edit
  evidence in `details.result`, and export failure in `details.cause`; do not
  reapply. Retained replay returns the original result/failure without exporting
  again. See [apply with a preview](../integrations/codex/skills/obsidian-tldraw/references/operations.md#apply-with-a-preview).
- `apply` supports named text operations `formatText`, `setTextList`, and
  `separateArrowLabel`. These preserve unrelated rich-text runs and arrow bindings;
  see [text formatting](../integrations/codex/skills/obsidian-tldraw/references/operations.md#text-formatting)
  for selection and list-conversion semantics and independent-label placement.
  `observe` accepts `includeRichText: true` to return exact rich text for selected
  shapes. `capabilities.textFormatting` describes the available marks and operations.
- `freehand` takes a `drawing` object, compiled to a synchronous SDK script.
- `insert-image` takes `path`, `revision`, and a local image `file`, plus optional
  `x`, `y`, `width`, `height`, `parentId`, `pageId`, `shapeId`, and `full`.
  PNG, WebP and JPEG bytes are preserved by default. Optional `maxDimension`,
  `format` (`original`/`webp`), `quality`, and `maxBytes` control processing.
- `image-info` takes `file` and the same processing options, without a diagram
  path or revision. It reports source/output dimensions and byte counts without
  editing documents. Insertion adds this report as `image` in its result. See
  [image insertion](cli.md#image-insertion) for sizing, storage, and result fields.
- `status(id)` reads a retained receipt; `forget(id)` releases it and its deduplication protection.
- `preview` accepts `format` (`webp` by default, or explicit `png`) and optional WebP
  `quality` (0–1, default 0.9), alongside its selection, scale, revision and output
  options. Optional `pageId` selects the export page without changing the selected
  page; IDs and bounds refer to that page. Output paths must end in
  `.webp` by default or `.png` with `format="png"` (case insensitive). Existing
  destinations must be writable regular files without symbolic or hard links. These
  checks also apply to `apply.preview` and `preview-many`. The result
  includes `format`, `path`, logical `width`/`height`, the exported `pageId`, and the captured `revision`.
- `preview-many` takes `path`, optional `revision`, and `outputs`: 1–32 preview
  option objects (`output` required, optional `pageId`, selectors, scale, format,
  and quality). Within one directory, output names must be distinct after
  Unicode normalization and case conversion on all platforms. The bridge
  renders all images and verifies the saved document before
  writing files. Returns `revision`, `persistence`, and ordered `previews` for
  that revision. The selected page is restored even on failure. Render, save,
  and revision failures preserve output files. Each file is replaced atomically. Earlier replacements can succeed
  before a later failure. `PREVIEW_WRITE_FAILED` reports completed `details.previews` and
  `details.failedPath` with outcome `unknown`. See [multiple views](../integrations/codex/skills/obsidian-tldraw/references/operations/preview.md#page-selection-and-multiple-views).
- Failures raise `BridgeError`; `as_dict()` exposes the same fields as CLI `error` objects.

Paths, revisions, image file types/layout, observation/preview options, and freehand input are validated
before connecting. Runtime operation and SDK validation apply to every caller.

The canonical [operations reference](../integrations/codex/skills/obsidian-tldraw/references/operations.md)
defines operation fields, coordinates, results, errors, and recovery.
See [connection diagnostics](../integrations/codex/skills/obsidian-tldraw/references/operations/connection.md)
for CLI discovery and troubleshooting.
Use [the freehand reference](../integrations/codex/skills/obsidian-tldraw/references/freehand.md)
for drawing input. These interfaces follow the [compatibility policy](development.md#compatibility-policy).

## Language-page actions

`language-status` takes `path` and optional `diagramId`; it returns a read-only
review of all relevant language pages and the observed document revision.
`language-checkpoint` takes `path`, `revision`, `checkpoint`, and optional `full`.
The checkpoint object requires `diagramId`, `editingSourcePageId`, `languages`,
`targetLanguage`, `kind` (`translation`, `adopt`, `layout`), `reason`, and
`reviewed: true`. It registers existing pages and updates only metadata through
revision checks, rollback, saved-state verification, and retained receipts.
The result includes `scriptResult`. Neither action performs translation.
See [multilingual workflow](multilingual.md) for interpretation and limitations.
