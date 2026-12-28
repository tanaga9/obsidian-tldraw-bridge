# Operations and recovery

Use `capabilities` to discover the runtime's API version, named operations and limits.
Registered shape types are reported after opening a document. Props still follow
the installed SDK; use `state` for exact records when compact observation is insufficient.

## Observe before editing

`observe <path>` reads the dedicated Editor's current page. It leaves the GUI
selection and viewport unchanged and does not report human selection. All modes
return revision, page IDs/names and bindings touching the returned shapes.

- To survey a page or find targets, use `--summary` (API `summary: true`). Each
  shape includes ID, type, page-space bounds and available text with its truncation flag.
- For known targets or regions, go straight to `--ids <id> ...` or `--bounds X Y W H`.
  Use normal observation for parent IDs, local rotation, z-order, opacity, locks
  and common styles. For page-wide style changes, read the relevant details directly.
  Before moving shapes, get parent-local `localPosition.x`/`y` for edit coordinates.
  Observation and preview bounds are in page coordinates.
- For exact formatting, use `--ids <id> ... --rich-text` (API `includeRichText: true`).
  This cannot be combined with `--summary`.

Pin detail reads to the summary with `--revision <revision> --page-id <currentPageId>`.
Restart observation on a revision or page conflict. Check `nextOffset` (100 shapes
by default, `--limit` up to 500). Continue with `--offset`, the same filters, mode,
revision and page ID as needed. Fetch relevant endpoints outside the subset.
Check `textTruncated` (2,000 characters) and `bindingsTruncated` (500 bindings).
Use `state --record-type shape` or `binding` when complete records are needed.

## Apply named operations

`apply <path> --revision <revision> --input <file>` accepts a JSON array or an object
with an `operations` array. Pass `--page-id <currentPageId>` from observation when
operations depend on the current page, such as creating shapes without a parent. Unlike `batch`, arguments are named:

```json
[
  {"op":"createShapes","shapes":[
    {"id":"shape:example","type":"geo","x":80,"y":80,
     "props":{"geo":"rectangle","w":220,"h":120,"color":"blue"}}
  ]},
  {"op":"alignShapes","ids":["shape:example"],"alignment":"left"}
]
```

| Operation | Required fields besides `op` |
| --- | --- |
| `createShapes`, `updateShapes` | `shapes`: nonempty array of SDK shape partials |
| `deleteShapes` | `ids`: nonempty array of shape IDs |
| `createBindings` | `bindings`: nonempty array of SDK binding partials |
| `deleteBindings` | `ids`: nonempty array of binding IDs |
| `alignShapes` | `ids`, `alignment`: `left`, `center-horizontal`, `right`, `top`, `center-vertical`, `bottom` |
| `distributeShapes` | `ids`, `axis`: `horizontal`, `vertical` |
| `setCurrentPage` | `pageId` |
| `formatText` | `id`, exact `text`, `marks`: boolean `bold`, `italic`, `code`, and/or `highlight`; optional 1-based `occurrence` |
| `setTextList` | `id`, `list`: `bullet` or `none`; converts the whole label |
| `separateArrowLabel` | `id`: arrow ID, `labelId`: unused text ID, parent-local `x`, `y`, positive displayed `width` |
| `undo`, `redo` | None; each must be the only operation in its request |

There must be 1–1,000 operations. Unknown operations/fields and invalid named
argument types are rejected before editing. SDK shape validation runs during
application; synchronous failures restore Store records. Ordinary batches share
one history boundary. Use stable IDs for subsequent updates and preserve
unrelated content. No automatic conflict resolution is performed.

### Text formatting

Prefer `formatText` for partial formatting of existing text. It splits only the
matched text runs and preserves other marks, link attributes, paragraphs, and
list structure. `true` adds a mark; `false` removes only that mark. Matching is
case-sensitive and literal, with newlines between paragraphs/list items and at
hard breaks. An absent or ambiguous match raises `TEXT_MATCH_FAILED` without
applying the batch. For repeated text, specify a 1-based `occurrence`.

```json
[{"op":"formatText","id":"shape:status","text":"Ready","marks":{"bold":true,"highlight":true}}]
```

For a single shape, the CLI avoids JSON entirely:

```sh
python3 "<skill-directory>/scripts/bridge.py" --vault <vault> --request-id <unique-id> format-text diagram.md --revision <revision> --shape-id shape:status --text Ready --bold --highlight --preview-output /absolute/path/review.webp
```

Use `--no-bold`, `--no-italic`, `--no-code`, or `--no-highlight` to remove a mark.
`--list bullet` / `--list none` converts the whole label between paragraphs and
a simple bullet list while retaining inline formatting. Complex/nested lists or
other block types are rejected; edit their exact rich-text structure instead.

`separateArrowLabel` transfers an arrow's rich text into a new text shape with
the same parent, rotation, opacity, font, and text color, then clears the
native label. Specify the new label's parent-local `x`, `y`, and displayed
`width` before rotation; choose enough width for the intended wrapping. The
operation preserves character size by adjusting scale using SDK font sizes,
rejecting unavailable font-size information. Arrow endpoints and bindings are
preserved. For example:

```json
[{"op":"separateArrowLabel","id":"shape:arrow","labelId":"shape:label","x":200,"y":80,"width":400}]
```

Inspect the label's context, wrapping, and clipping, particularly inside frames.
The label is independent: update its placement when moving/reconnecting the
arrow. Text operations require an unlocked rich-text shape and are available
through `apply` / `format-text`, not the SDK-only `batch` interface. They share
normal revision, rollback, persistence, Undo/Redo, and retained-request behavior.

### Apply with a preview

Use a fresh WebP path by default. Replace an existing writable image only when
intended. See [preview options](operations/preview.md) for other formats, output
constraints, page selection and multiple views.

For repeated revisions, add `--preview-output <absolute-image-path>` to `apply`.
Optional `--preview-ids <id> ...` or `--preview-bounds X Y W H` selects the
review region; `--preview-scale`, `--preview-format`, and `--preview-quality`
have the same semantics as standalone preview options. Without a region, export
the whole current page. ID-only exports omit unselected context; bounds crops
include surrounding shapes. Retain enough context for affected-quality review.

Python callers pass `preview: {output, ids?, bounds?, scale?, format?, quality?}`
alongside the normal `apply` arguments. Preview options and the export API are
checked before editing; selectors are resolved against the resulting page, so
newly created shapes may be selected. An invalid post-edit selection can still
fail after the edit is saved.

The request edits once, verifies persistence, then exports with the resulting
revision pinned. The result adds `preview` with the usual image path, dimensions,
format, revision and SHA-256. `result.revision`, `persistence.revision`, and
`preview.revision` match on success. This is one retained request, not a
transaction spanning editing and image output, and does not lock human edits.
Inspect the image; successful export does not establish readability or meaning.
Reuse its matching persistence receipt instead of an extra `saved` call unless
intervening changes or recovery require fresh evidence.

If saving fails, the existing save errors apply and no preview is attempted.
If export fails after saving, `EDIT_PREVIEW_FAILED` has outcome `applied`;
`details.result` contains the saved edit result and `details.cause` describes
the export failure. Do not reapply. Inspect current state, export separately,
and verify saving for that revision. Replaying the identical retained request
returns the original success or failure without editing or exporting again;
if the output was removed or overwritten, export separately with a fresh request.

## Exact records by type

`state <path> --record-type shape` returns only shape records; use
`--record-type binding` for bindings, or another registered document record
`typeName` such as `page` or `asset`. Python callers pass `recordType`.
The response keeps `records`, adds `recordType`, and retains the revision of the
**whole document**. Without a filter, all document records are returned.
Discriminate records with `typeName`: both an arrow shape and its binding have
`type: "arrow"`, so filtering only by `type` does not identify shapes safely.

## Results and failure recovery

`apply`, `batch`, `script`, `freehand`, and `insert-image` return compact summaries: `path`,
`revision`, `currentPageId`, net document-record `changes`, and `persistence`.
Use `--full` for full records and diagnostics; keep it unchanged on replay.
Observation, state reads, and revision checks first drain pending changes from
other synchronizing Editors for that document. Successful edits verify that the
revision produced by the edit still matches the saved state; a concurrent change
is reported as `SAVE_CONFLICT`. This does not lock human editing.
`saved` results and edit `persistence` include the `revision` verified against
Markdown. Match it to the state or preview revision when associating evidence.

State and revisions cover all SDK document-scope records, including settings,
pages, shapes, bindings, and assets. Session records are excluded.

CLI errors have an `error` object with `code`, `message`, `outcome`, and, where
available, `requestId` and `details`:

- `INVALID_INPUT`: correct the input. The request was not applied.
- `OUTPUT_FAILED`: the command completed, but its JSON result could not be
  written to stdout. `details.result` retains that result and `requestId` is
  included when supplied. Mutating commands report `applied`; read-only commands
  report `not_applied`. For `status`, the outcome is `unknown` for the underlying
  request; inspect the retained receipt in `details.result`. Do not repeat mutations
  because of an output failure. Diagnostics escape Unicode if necessary.
- `REVISION_CONFLICT` or `PAGE_CONFLICT`: observe again and re-plan; do not replay the stale edit.
- For `DOCUMENT_PATH_CONFLICT`, check the outcome before taking any further
  action. Follow the [session recovery steps](operations/sessions.md#session-lifecycle).
- `SAVE_CONFLICT` with outcome `applied`: the document changed during saving,
  so the original edit result cannot be confirmed as the persisted state. Inspect
  current content and `saved`; do not reapply blindly. Details include the
  original `revision` and `actualRevision`. Other editors' changes are preserved.
- `SAVE_UNCONFIRMED` with outcome `applied`: the edit was applied but saving was
  not confirmed. Inspect `state` and `saved`; do not apply it again. Details
  include the revision produced by the edit.
- `EDIT_PREVIEW_FAILED` with outcome `applied`: editing and saving succeeded,
  but image export failed. Inspect `details.result` and `details.cause`; obtain a
  fresh preview and matching saved evidence without reapplying the edit.
- `RESULT_UNKNOWN` with outcome `unknown`: a transport failure or timeout left
  execution uncertain. Use `status <request-id>` or repeat the identical request
  with the same explicit ID while its receipt is retained. After a restart or
  `REQUEST_NOT_FOUND`, inspect the saved document and plan remaining work as
  described in [session lifecycle](operations/sessions.md#session-lifecycle); do not replay the uncertain
  edit under either the old ID or a new ID without checking its effects.
- `RUNTIME_BUSY` / `RECEIPT_CAPACITY`: the new request was not admitted. Wait for the running request or release completed receipts before resubmitting.
- `REQUEST_ID_REUSED`: choose a fresh ID for a different intended request.
- `REQUEST_NOT_FOUND`: the receipt is unavailable, possibly after a restart or `forget`. This does not prove the edit was not applied; inspect the document.
- Other failures include an outcome of `not_applied` or `unknown`. In particular,
  script failures have unknown overall outcome because side effects outside the
  Store cannot be restored. Inspect the state before continuing.

`status <request-id>` reads the retained receipt without dispatching or repeating
an edit. It returns `running`, `complete` with `result`, or `failed` with `failure`.
It does not release the receipt. A failed receipt records that attempt; `saved`
can confirm later recovery without changing the original receipt.

Explicit IDs remain until `forget` or an Obsidian restart. Automatic receipts are
released after success or a confirmed unapplied failure; uncertain/applied failures
remain for inspection. At capacity, release completed receipts using `forget`.
Forgetting removes deduplication protection. Receipts do not survive restart.

Preview renders the dedicated Editor's current page; switch pages first to
export another. Revision checks before and after asynchronous rendering protect
the output file from stale exports, but do not lock out human edits.
