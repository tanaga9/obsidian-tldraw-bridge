# Image preview

When a suitable image has been exported into the vault, consider setting the
optional `tldraw-preview` frontmatter property to a quoted wikilink to that
image as the note's cover for Obsidian Bases. This can be done when saving
the export or later when setting up a gallery for existing notes. Keep the
current link while it still points to
a suitable cover. Replace a broken or outdated link when a suitable export
exists, or remove the unusable property if none is available. Leave the
property absent when there is no suitable image or a cover is unwanted.
Export images when the drawing task calls for them. The gallery property
itself does not require an export. Apply the same concurrent-save precautions
as for [Markdown body edits](markdown-body.md#markdown-body-edits) and verify the saved property.

For overview/detail images from one editable source, use `--bounds X Y W H`
to crop the rendered whole exported page in page coordinates. This retains
occlusion and existing parent clipping. Selecting a frame with `--ids` instead
exports that frame and its descendants, not all shapes overlapping its bounds.
Choose nesting, deliberate overlap, or cropping using
[frame behavior and focused views](../diagramming/tldraw.md#frames).

`preview <path> --output <absolute-image-path>` exports WebP by default, without an
intermediate PNG or external converter. Use `--format png` for lossless PNG output. `quality` is a finite number from 0 to 1, defaults to 0.9
for WebP, and is rejected for PNG. Match the extension to the
format for every output, including edit previews. Use `.webp` by default and
`.png` with explicit PNG format. Avoid symbolic and hard links. Only select
an existing image if it is writable and should be replaced.
The Python API accepts the same `format` and `quality` fields.

Existing `ids`, `part`, `bounds`, `scale` and `revision` options apply to both
formats. Preview includes a light background. The result reports `path`,
`format`, logical `width`/`height`, the captured `revision`, and `sha256` of the
exported image bytes. It also reports the exported `pageId`. Use this hash to detect an overwritten image when retaining
export evidence. The SDK's default
raster pixel ratio is 2, so actual image pixel dimensions are twice the reported
logical dimensions. Rendering failures, encoder fallback to a different format, and
revision conflicts leave existing output files unchanged.

## Page selection and multiple views

Add `--page-id <page:ID>` to `preview` to export another page. Without it,
export the dedicated Editor's selected page. Selectors and bounds refer to the
exported page. The selected page is restored on success and failure; document
records and the GUI camera are not edited. If a concurrent edit deletes the
original page, it cannot be restored; observe again after resolving the conflict.

For several language pages, frames, or crops of one note, use
`preview-many <path> --revision <revision> --input <outputs.json>` (`-` for stdin).
The input is a JSON array of 1–32 objects with `output` and optional `pageId`,
`ids`, `part`, `bounds`, `scale`, `format`, and `quality`. Each follows standalone
preview semantics. Omitted `pageId` uses the original selected page. Output
directories must exist. In a single directory, names must be distinct even
after Unicode normalization and case conversion. Python callers use
`Bridge.call("preview-many", {"path": path, "revision": revision, "outputs": [...]})`.

All views are rendered before writing files, and the document must remain at
one revision through rendering and saved-state verification. Success returns
`revision`, matching `persistence`, and ordered `previews` with each image's
path, page ID, dimensions, format, revision, and hash. Inspect the images;
successful export does not establish readability. Retained replay returns the
original receipt without rewriting images.

Validation, rendering, save-check, and revision failures leave outputs unchanged.
Each image is written to a temporary file and renamed into place. If a later
write fails, earlier replacements remain. `PREVIEW_WRITE_FAILED` reports outcome
`unknown`, completed receipts in `details.previews` and `details.failedPath`.
Inspect the files and export again with a new request ID. This action never edits
the document.
