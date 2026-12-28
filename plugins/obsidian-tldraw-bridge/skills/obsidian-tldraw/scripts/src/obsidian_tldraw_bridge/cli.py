"""JSON CLI for structured operations and trusted SDK scripts."""
import argparse
import hashlib
import json
import sys
from pathlib import Path
from .obsidian import BridgeError, Client
from .api import Bridge, list_vaults
from .freehand import plan_passes


def parser():
    p = argparse.ArgumentParser(description="Operate local Obsidian tldraw Markdown diagrams.")
    p.add_argument("--vault", help="Obsidian vault name or ID. Omit for vaults and freehand-plan. "
                                  "Required for all other commands.")
    p.add_argument("--obsidian", help="Obsidian CLI executable")
    p.add_argument("--timeout", type=float, default=30, help="Total dispatch/poll timeout in seconds (default: 30)")
    p.add_argument("--request-id", help="Idempotent request id; reuse only with identical arguments")
    pretty_help = "Indent JSON output for readability (default: compact JSON)"
    p.add_argument("--pretty", action="store_true", help=pretty_help)
    sub = p.add_subparsers(dest="command", required=True)
    vaults = sub.add_parser("vaults", help="List registered vaults and on-disk tldraw installation status")
    vaults.add_argument("--config-dir", default=".obsidian", help="Configuration folder name to inspect in each vault (default: .obsidian)")
    body = sub.add_parser("markdown-body", help="Read prose above drawing and whole-file hash")
    body.add_argument("path")
    body_update = sub.add_parser("markdown-body-update", help="Replace prose using a whole-file hash; requires closed editors")
    body_update.add_argument("path")
    body_update.add_argument("--file-hash", required=True)
    body_update.add_argument("--input", required=True, help="UTF-8 body text file, or - for stdin")
    sub.add_parser("doctor")
    sub.add_parser("capabilities", help="Discover runtime operations and limits")
    style_spec = sub.add_parser("style-spec", help="Read installed style values and defaults from an open document")
    style_spec.add_argument("path", help="Open vault-relative .md path")
    style_spec.add_argument("--shape-type", required=True, help="Registered shape type, e.g. geo")
    languages = sub.add_parser('language-status', help='Inspect language freshness without translating or changing pages')
    languages.add_argument('path')
    languages.add_argument('--diagram-id', help='Inspect one logical diagram in this note')
    checkpoint = sub.add_parser('language-checkpoint', help='Record a reviewed translation/layout checkpoint; never translates')
    checkpoint.add_argument('path')
    checkpoint.add_argument('--revision', required=True)
    checkpoint.add_argument('--input', required=True, help='Reviewed checkpoint JSON file, or - for stdin')
    sub.add_parser("status", help="Inspect a retained request without re-executing it").add_argument("id")
    reveal = sub.add_parser("reveal", help="Show a shape in the Obsidian diagram tab")
    reveal.add_argument("path")
    reveal.add_argument("--shape-id", required=True)
    observe = sub.add_parser("observe", help="Read compact current-page shapes, text, bounds, and connections")
    observe.add_argument("path")
    observe.add_argument("--revision", help="Pin the document revision (required with a nonzero offset)")
    observe.add_argument("--page-id", help="Pin currentPageId (required with a nonzero offset)")
    observe.add_argument("--limit", type=int, default=100)
    observe.add_argument("--offset", type=int, default=0)
    detail = observe.add_mutually_exclusive_group()
    detail.add_argument("--summary", action="store_true",
                        help="Show only shape IDs, types, page bounds and text, keeping bindings and pagination")
    detail.add_argument("--rich-text", action="store_true", help="Include exact richText documents for the selected shapes")
    selection = observe.add_mutually_exclusive_group()
    selection.add_argument("--ids", nargs="+")
    selection.add_argument("--bounds", nargs=4, type=float, metavar=("X", "Y", "W", "H"))
    apply = sub.add_parser("apply", help="Apply named, validated operations")
    apply.add_argument("path")
    apply.add_argument("--revision", required=True)
    apply.add_argument("--page-id", help="Reject if the dedicated Editor changed pages")
    apply.add_argument("--input", required=True, help="Operations JSON file, or - for stdin")
    text = sub.add_parser('format-text', help='Format an exact phrase without rebuilding rich-text JSON')
    text.add_argument('path')
    text.add_argument('--revision', required=True)
    text.add_argument('--page-id')
    text.add_argument('--shape-id', required=True)
    text.add_argument('--text', help='Exact phrase; repeated phrases require --occurrence')
    text.add_argument('--occurrence', type=int, help='1-based match occurrence')
    for mark in ('bold', 'italic', 'code', 'highlight'):
        flags = text.add_mutually_exclusive_group()
        flags.add_argument('--' + mark, dest=mark, action='store_const', const=True, default=None)
        flags.add_argument('--no-' + mark, dest=mark, action='store_const', const=False)
    text.add_argument('--list', choices=('bullet', 'none'), help='Convert the entire label to/from a simple bullet list')
    for edit_parser in (apply, text):
        edit_parser.add_argument("--preview-output", help="After saving, export to .webp or .png matching --preview-format")
        preview_region = edit_parser.add_mutually_exclusive_group()
        preview_region.add_argument("--preview-ids", nargs="+", help="Export these shapes; include affected connections and context")
        preview_region.add_argument("--preview-bounds", nargs=4, type=float, metavar=("X", "Y", "W", "H"))
        edit_parser.add_argument("--preview-scale", type=float)
        edit_parser.add_argument("--preview-format", choices=("png", "webp"))
        edit_parser.add_argument("--preview-quality", type=float)
    sub.add_parser("forget", help="Release a completed receipt; its id must not be retried afterwards").add_argument("id")
    create = sub.add_parser("create", help="Create a new tldraw Markdown note and open its editor session")
    create.add_argument("path", help="New vault-relative .md path")
    create.add_argument("--body-input", help="Optional initial UTF-8 body file, or - for stdin")
    for command in ("open", "state", "saved", "close"):
        command_parser = sub.add_parser(command)
        command_parser.add_argument("path", help="Vault-relative .md path")
        if command == "open":
            command_parser.add_argument("--full", action="store_true", help="Include all document records in the session result")
        if command == "state":
            command_parser.add_argument("--record-type", help="Filter exact records by typeName, e.g. shape or binding")
    batch = sub.add_parser("batch")
    batch.add_argument("path")
    batch.add_argument("--revision", required=True)
    batch.add_argument("--input", required=True, help="Operations JSON file, or - for stdin")
    script = sub.add_parser("script", help="Run trusted synchronous JS with editor/app/plugin/require")
    script.add_argument("path")
    script.add_argument("--revision", required=True)
    script.add_argument("--input", required=True, help="Trusted JavaScript file, or - for stdin")
    freehand = sub.add_parser("freehand", help="Create or redraw named strokes from authored curves")
    freehand.add_argument("path")
    freehand.add_argument("--revision", required=True)
    freehand.add_argument("--input", required=True, help="Stroke definitions JSON file, or - for stdin")
    plan = sub.add_parser("freehand-plan", help="Validate and split strokes into ordered edits without connecting")
    plan.add_argument("--input", required=True, help="Stroke definitions JSON file, or - for stdin")
    image = sub.add_parser("insert-image", help="Embed a local PNG, WebP or JPEG image")
    image.add_argument("path", help="Open vault-relative .md path")
    image.add_argument("--revision", required=True)
    info = sub.add_parser('image-info', help='Inspect image dimensions and embedded size without editing a diagram')
    for image_parser in (image, info):
        image_parser.add_argument('--file', required=True, help='Local PNG, WebP or JPEG file')
        image_parser.add_argument('--max-dimension', type=int, help='Resize pixels to fit this longest edge; never upscale')
        image_parser.add_argument('--format', choices=('original', 'webp'), help='Default: original; WebP conversion is opt-in')
        image_parser.add_argument('--quality', type=float, help='WebP encoding quality 0–1 (default 0.85 when encoding)')
        image_parser.add_argument('--max-bytes', type=int, help='Optional limit on processed image bytes, before base64 encoding')
    for dimension in ('x', 'y', 'width', 'height'):
        image.add_argument('--' + dimension, type=float)
    image.add_argument('--parent-id', help="Parent shape on the current page; coordinates are parent-local")
    image.add_argument('--page-id', help="Pin the current page")
    image.add_argument('--shape-id', help="Optional new shape: ID (existing shapes are never replaced)")
    for edit_parser in (apply, text, batch, script, freehand, image, checkpoint):
        edit_parser.add_argument("--full", action="store_true", help="Include full document records and editor diagnostics in the result")
    previews = sub.add_parser("preview-many", help="Export multiple views of one saved document revision")
    previews.add_argument("path")
    previews.add_argument("--revision")
    previews.add_argument("--input", required=True, help="JSON array of preview options, or - for stdin")
    preview = sub.add_parser("preview")
    preview.add_argument("path")
    preview.add_argument("--output", required=True, help="Use .webp by default or .png with --format png")
    preview.add_argument("--revision")
    preview.add_argument("--page-id", help="Export this page without changing the selected page")
    region = preview.add_mutually_exclusive_group()
    region.add_argument("--ids", nargs="+", help="Preview only these shape IDs on the exported page")
    region.add_argument("--part", help="Preview only freehand strokes tagged with this part")
    region.add_argument("--bounds", nargs=4, type=float, metavar=("X", "Y", "W", "H"),
                        help="Crop the exported page to this page-coordinate rectangle, including surrounding shapes")
    preview.add_argument("--scale", type=float, default=1, help="Export scale, greater than 0 and at most 4")
    preview.add_argument("--format", choices=('png', 'webp'), help="Output format (default: webp; not inferred from the filename)")
    preview.add_argument("--quality", type=float, help="WebP encoding quality 0–1 (default 0.9); not supported with --format png")
    # Accept --pretty on either side of the command without resetting a global flag.
    for command_parser in sub.choices.values():
        command_parser.add_argument("--pretty", action="store_true", default=argparse.SUPPRESS, help=pretty_help)
    return p


def _read_input(path):
    if path != "-":
        return Path(path).read_text(encoding="utf-8-sig")
    # Decode redirected input independently of Python's locale or stdio settings.
    buffer = getattr(sys.stdin, "buffer", None)
    if buffer is not None:
        return buffer.read().decode("utf-8-sig")
    source = sys.stdin.read()
    return source[1:] if source.startswith("\ufeff") else source


def _print_json(value, stream, *, pretty=False, ensure_ascii=False):
    formatting = {"indent": 2} if pretty else {"separators": (",", ":")}
    text = json.dumps(value, ensure_ascii=ensure_ascii, **formatting) + "\n"
    buffer = getattr(stream, "buffer", None)
    if buffer is not None:
        stream.flush()
        buffer.write(text.encode("utf-8"))
        buffer.flush()
    else:
        # In-process callers may supply text-only streams such as StringIO.
        stream.write(text)
        stream.flush()


def main(argv=None):
    options = parser().parse_args(argv)
    try:
        if options.command == 'freehand-plan':
            if options.vault is not None or options.request_id is not None:
                raise BridgeError('freehand-plan does not accept --vault or --request-id', code='INVALID_INPUT', outcome='not_applied')
            passes = plan_passes(json.loads(_read_input(options.input)))
            manifest = [{'index': i + 1, 'strokeCount': len(part['strokes']),
                         'sha256': hashlib.sha256(json.dumps(part, sort_keys=True, separators=(',', ':'),
                                                               ensure_ascii=True).encode('utf-8')).hexdigest()}
                        for i, part in enumerate(passes)]
            result = {'passes': passes, 'passCount': len(passes), 'manifest': manifest, 'atomic': False,
                      'recovery': 'Record each pass hash, unique request ID, and saved revision. Stop on uncertain outcomes; inspect status and saved content before resuming. Hashes do not prove an edit was applied.'}
        elif options.command == 'vaults':
            if options.vault is not None or options.request_id is not None:
                raise BridgeError('vaults does not accept --vault or --request-id', code='INVALID_INPUT', outcome='not_applied')
            result = list_vaults(options.obsidian, options.timeout, options.config_dir)
        else:
            result = _execute(options)
    except (BridgeError, OSError, ValueError, KeyError) as exc:
        error = exc if isinstance(exc, BridgeError) else BridgeError(str(exc), code="INVALID_INPUT", outcome="not_applied")
        _print_json({"error": error.as_dict()}, sys.stderr, pretty=options.pretty)
        return 1
    return _output(options, result)


def _execute(options):
    bridge = Bridge(options.vault, options.obsidian, options.timeout, client_factory=Client)
    args = {}
    if hasattr(options, "path"):
        args["path"] = options.path
    if getattr(options, "full", False):
        args["full"] = True
    if getattr(options, "revision", None):
        args["revision"] = options.revision
    if options.command == 'create' and options.body_input is not None:
        args['body'] = _read_input(options.body_input)
    if options.command == 'markdown-body-update':
        args['fileHash'] = options.file_hash
        args['body'] = _read_input(options.input)
    if options.command == 'state' and options.record_type is not None:
        args['recordType'] = options.record_type
    if options.command == 'preview-many':
        args['outputs'] = json.loads(_read_input(options.input))
    if options.command == 'format-text':
        marks = {key: getattr(options, key) for key in ('bold', 'italic', 'code', 'highlight')
                 if getattr(options, key) is not None}
        if bool(marks) != (options.text is not None) or (options.occurrence is not None and not marks):
            raise ValueError('--text and at least one mark flag must be used together; --occurrence requires --text')
        operations = []
        if marks:
            op = {'op': 'formatText', 'id': options.shape_id, 'text': options.text, 'marks': marks}
            if options.occurrence is not None:
                op['occurrence'] = options.occurrence
            operations.append(op)
        if options.list is not None:
            operations.append({'op': 'setTextList', 'id': options.shape_id, 'list': options.list})
        if not operations:
            raise ValueError('Specify mark flags or --list')
        args['operations'] = operations
    if options.command == "style-spec":
        args["shapeType"] = options.shape_type
    if options.command == 'language-status' and options.diagram_id is not None:
        args['diagramId'] = options.diagram_id
    if options.command in ('insert-image', 'image-info'):
        args['file'] = options.file
        for option, key in (('max_dimension', 'maxDimension'), ('format', 'format'), ('quality', 'quality'), ('max_bytes', 'maxBytes')):
            value = getattr(options, option)
            if value is not None:
                args[key] = value
    if options.command == 'insert-image':
        for key in ('x', 'y', 'width', 'height', 'parent_id', 'page_id', 'shape_id'):
            value = getattr(options, key)
            if value is not None:
                args[{'parent_id': 'parentId', 'page_id': 'pageId', 'shape_id': 'shapeId'}.get(key, key)] = value
    if options.command in ("apply", "batch", "script", "freehand", "language-checkpoint"):
        source = _read_input(options.input)
        if options.command in ("apply", "batch"):
            data = json.loads(source)
            args["operations"] = data["operations"] if isinstance(data, dict) else data
        elif options.command == 'language-checkpoint':
            args['checkpoint'] = json.loads(source)
        elif options.command == "freehand":
            args["drawing"] = json.loads(source)
        else:
            args["code"] = source
    if options.command == "reveal":
        args["shapeId"] = options.shape_id
    if options.command in ("observe", "preview"):
        if options.ids is not None:
            args["ids"] = options.ids
        if options.bounds is not None:
            args["bounds"] = dict(zip(("x", "y", "w", "h"), options.bounds))
    if options.command in ("apply", "format-text") and options.page_id is not None:
        args["pageId"] = options.page_id
    if options.command in ("apply", "format-text"):
        preview = {key: getattr(options, "preview_" + key) for key in
                   ("output", "ids", "bounds", "scale", "format", "quality")
                   if getattr(options, "preview_" + key) is not None}
        if "bounds" in preview:
            preview["bounds"] = dict(zip(("x", "y", "w", "h"), preview["bounds"]))
        if preview:
            args["preview"] = preview
    if options.command == "observe":
        args.update(limit=options.limit, offset=options.offset)
        if options.summary:
            args['summary'] = True
        if options.rich_text:
            args['includeRichText'] = True
        if options.page_id is not None:
            args["pageId"] = options.page_id
    if options.command == "preview":
        if options.page_id is not None:
            args["pageId"] = options.page_id
        args["output"] = options.output
        if options.format is not None:
            args['format'] = options.format
        if options.quality is not None:
            args['quality'] = options.quality
        if options.scale != 1:
            args["scale"] = options.scale
        if options.part is not None:
            args["part"] = options.part
    if options.command == "forget":
        result = bridge.forget(options.id)
    elif options.command == "status":
        result = bridge.status(options.id)
    else:
        result = bridge.call('apply' if options.command == 'format-text' else options.command, args, options.request_id)
    return result


def _output(options, result):
    # Output errors happen after execution and cannot make a completed edit
    # unapplied. Keep the successful result, including when no receipt was retained.
    try:
        _print_json(result, sys.stdout, pretty=options.pretty)
    except (OSError, ValueError) as exc:
        if isinstance(exc, OSError):
            # Discard pending output so shutdown does not retry a failed flush
            # and append a traceback to the structured stderr diagnostic.
            try:
                close = getattr(sys.stdout, 'close', None)
                if close is not None:
                    close()
            except (OSError, ValueError):
                pass
        mutating = options.command in {'create', 'open', 'reveal', 'close', 'apply', 'batch', 'script',
                                       'freehand', 'insert-image', 'preview', 'preview-many', 'forget', 'language-checkpoint', 'format-text', 'markdown-body-update'}
        outcome = 'applied' if mutating else 'unknown' if options.command == 'status' else 'not_applied'
        request_id = options.id if options.command in {'status', 'forget'} else options.request_id
        error = BridgeError('Could not output completed command result: ' + str(exc),
                            code='OUTPUT_FAILED', outcome=outcome, request_id=request_id,
                            details={'command': options.command, 'result': result,
                                     'recovery': 'The command completed. Inspect this result; do not repeat mutations.'})
        # Escaping also preserves results that could not be encoded as UTF-8.
        _print_json({'error': error.as_dict()}, sys.stderr, pretty=options.pretty, ensure_ascii=True)
        return 1
    return 0
