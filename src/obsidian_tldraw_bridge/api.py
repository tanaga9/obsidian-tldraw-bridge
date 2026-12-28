"""Shared operation boundary for CLI and other adapters; no shell or CLI parsing."""
import os
import stat
import unicodedata
from pathlib import Path
from .obsidian import BridgeError, Client, validate_connection
from .freehand import compile_script
from .images import load_image
from .validation import is_finite_number
from .vaults import list_vaults


class Bridge:
    """Validate requests before connecting, then use the existing live runtime."""
    def __init__(self, vault, executable=None, timeout=30, client_factory=Client):
        validate_connection(vault, timeout)
        self.config = (vault, executable, timeout)
        self.client_factory = client_factory

    def call(self, action, args=None, request_id=None):
        if request_id is not None and (not isinstance(request_id, str) or not request_id.strip()):
            raise BridgeError("Request ID must be nonempty", code="INVALID_INPUT", outcome="not_applied")
        args = self.prepare(action, {} if args is None else args)
        client = self.client_factory(*self.config)
        return client.call("script" if action == "freehand" else action, args, request_id)

    def status(self, request_id):
        if not isinstance(request_id, str) or not request_id.strip():
            raise BridgeError("Specify a request ID", code="INVALID_INPUT", outcome="not_applied")
        return self.client_factory(*self.config).status(request_id)

    def forget(self, request_id):
        if not isinstance(request_id, str) or not request_id.strip():
            raise BridgeError("Specify a request ID", code="INVALID_INPUT", outcome="not_applied")
        return self.client_factory(*self.config).forget(request_id)

    @staticmethod
    def prepare(action, arguments):
        def invalid(message):
            raise BridgeError(message, code="INVALID_INPUT", outcome="not_applied")
        fields = {
            "doctor": set(), "capabilities": set(), "create": {"path", "body"},
            "markdown-body": {"path"}, "markdown-body-update": {"path", "body", "fileHash"},
            "style-spec": {"path", "shapeType"},
            "language-status": {"path", "diagramId"},
            "language-checkpoint": {"path", "revision", "checkpoint", "full"},
            "open": {"path", "currentPageId", "full"}, "state": {"path", "recordType"}, "saved": {"path"}, "close": {"path"},
            "reveal": {"path", "shapeId"},
            "observe": {"path", "revision", "pageId", "limit", "offset", "ids", "bounds", "summary", "includeRichText"},
            "apply": {"path", "revision", "pageId", "operations", "full", "preview"}, "batch": {"path", "revision", "operations", "full"},
            "script": {"path", "revision", "code", "full"}, "freehand": {"path", "revision", "drawing", "full"},
            "image-info": {"file", "maxDimension", "format", "quality", "maxBytes"},
            "insert-image": {"path", "revision", "file", "x", "y", "width", "height", "parentId", "pageId", "shapeId", "full",
                             "maxDimension", "format", "quality", "maxBytes"},
            "preview-many": {"path", "revision", "outputs"},
            "preview": {"path", "revision", "pageId", "output", "ids", "bounds", "part", "scale", "format", "quality"},
        }
        if not isinstance(action, str) or action not in fields:
            invalid("Unknown action")
        if not isinstance(arguments, dict) or set(arguments) - fields[action]:
            invalid("Arguments must be an object with known fields")
        args = dict(arguments)
        if action == "open" and "full" in args and not isinstance(args["full"], bool):
            invalid("full must be a boolean")
        if action == "apply" and "preview" in args:
            preview = args["preview"]
            allowed = {"output", "ids", "bounds", "scale", "format", "quality"}
            if not isinstance(preview, dict) or set(preview) - allowed:
                invalid("Edit preview must be an object with output and optional ids, bounds, scale, format, quality")
            prepared = Bridge.prepare("preview", {"path": args.get("path"), **preview})
            prepared.pop("path")
            args["preview"] = prepared
        if action == "state" and "recordType" in args:
            if not isinstance(args["recordType"], str) or not args["recordType"].strip():
                invalid("recordType must be a nonempty record typeName")
        if action == "preview-many":
            outputs = args.get("outputs")
            allowed = fields["preview"] - {"path", "revision"}
            if not isinstance(outputs, list) or not 1 <= len(outputs) <= 32:
                invalid("outputs must contain 1-32 preview specifications")
            prepared = []
            for output in outputs:
                if not isinstance(output, dict) or set(output) - allowed:
                    invalid("Each output must contain only preview options")
                item = Bridge.prepare("preview", {"path": args.get("path"), **output})
                item.pop("path")
                prepared.append(item)
            try:
                keys = {_preview_key(Path(item["output"])) for item in prepared}
            except OSError as exc:
                invalid(str(exc))
            if len(keys) != len(prepared):
                invalid("Preview output names must be distinct ignoring case in each directory")
            args["outputs"] = prepared
        if action == "markdown-body-update" or (action == "create" and "body" in args):
            import re
            if not isinstance(args.get("body"), str):
                invalid("Body text is required")
            if action == "markdown-body-update" and (not isinstance(args.get("fileHash"), str) or not re.fullmatch(r"[a-f0-9]{64}", args["fileHash"])):
                invalid("SHA-256 fileHash is required")
            if args["body"] and not args["body"].endswith("\n"):
                invalid("Nonempty body must end in a newline")
            if "!!!_START_OF_TLDRAW_DATA__DO_NOT_CHANGE_THIS_PHRASE_!!!" in args["body"] or "!!!_END_OF_TLDRAW_DATA__DO_NOT_CHANGE_THIS_PHRASE_!!!" in args["body"]:
                invalid("Drawing markers are forbidden in body")
        if action == "style-spec":
            if not isinstance(args.get("shapeType"), str) or not args["shapeType"].strip():
                invalid("Specify a nonempty shapeType")
        if action not in {"doctor", "capabilities", "image-info"}:
            path = args.get("path")
            if (not isinstance(path, str) or not path or path.startswith("/") or
                    ".." in path.split("/") or "\\" in path or not path.endswith(".md")):
                invalid("Use a vault-relative Markdown path without traversal")
        if action in {"apply", "batch", "script", "freehand", "insert-image", "language-checkpoint"}:
            if not isinstance(args.get("revision"), str) or not args["revision"]:
                invalid("A revision is required for edits")
        if action == 'language-status' and 'diagramId' in args:
            if not isinstance(args['diagramId'], str) or not args['diagramId'].strip():
                invalid('diagramId must be nonempty')
        if action == 'language-checkpoint':
            check = args.get('checkpoint')
            required = {'diagramId', 'editingSourcePageId', 'languages', 'targetLanguage', 'kind', 'reason', 'reviewed'}
            if not isinstance(check, dict) or set(check) != required:
                invalid('checkpoint requires diagramId, editingSourcePageId, languages, targetLanguage, kind, reason, reviewed')
            for key in ('diagramId', 'editingSourcePageId', 'targetLanguage', 'reason'):
                if not isinstance(check[key], str) or not check[key].strip():
                    invalid(key + ' must be nonempty')
            if check['kind'] not in ('translation', 'adopt', 'layout') or check['reviewed'] is not True:
                invalid('Checkpoint requires a supported kind and reviewed=true after inspecting both pages')
            languages = check['languages']
            reserved = {'__proto__', 'constructor', 'prototype'}
            if (check['diagramId'] in reserved or not isinstance(languages, dict) or len(languages) < 2 or
                any(not isinstance(k, str) or not k.strip() or k in reserved or not isinstance(v, str) or
                    not v.startswith('page:') for k, v in languages.items()) or
                len(set(languages.values())) != len(languages) or
                check['editingSourcePageId'] not in languages.values() or
                check['targetLanguage'] not in languages or
                languages[check['targetLanguage']] == check['editingSourcePageId']):
                invalid('Use distinct registered source/target pages and valid diagram/language keys')
        if action in {"insert-image", "image-info"}:
            for key in ('maxDimension', 'maxBytes'):
                if key in args and (type(args[key]) is not int or args[key] <= 0):
                    invalid(key + ' must be a positive integer')
            if args.get('format', 'original') not in ('original', 'webp'):
                invalid('format must be original or webp')
            if 'quality' in args and (isinstance(args['quality'], bool) or not isinstance(args['quality'], (int, float))
                                     or not 0 <= args['quality'] <= 1 or args.get('format') != 'webp'):
                invalid('quality must be between 0 and 1 and requires format=webp')
            for key in ('x', 'y', 'width', 'height'):
                if key in args and (not is_finite_number(args[key]) or (key in ('width', 'height') and args[key] <= 0)):
                    invalid(key + ' must be finite' + (' and positive' if key in ('width', 'height') else ''))
            for key, prefix in (('parentId', 'shape:'), ('shapeId', 'shape:'), ('pageId', 'page:')):
                if key in args and (not isinstance(args[key], str) or not args[key].startswith(prefix)):
                    invalid(key + ' must be a ' + prefix + ' ID')
            if not isinstance(args.get('file'), str) or not args['file']:
                invalid('Specify an image file')
            try:
                args.update(load_image(args.pop('file')))
            except (OSError, ValueError) as exc:
                invalid(str(exc))
            # The retained request compares serialized arguments. Keep CLI and
            # Python image calls identical even when callers order keys differently.
            args = dict(sorted(args.items()))
        if action == "freehand":
            try:
                args["code"] = compile_script(args.pop("drawing"))
            except (ValueError, KeyError, TypeError) as exc:
                invalid(str(exc))
            # All adapters send the same compiled script to the runtime.
        if action in {"observe", "preview"}:
            selectors = [key for key in ("ids", "bounds", "part") if key in args]
            if len(selectors) > 1:
                invalid("Choose ids, part, or bounds, not more than one")
            if "ids" in args and (not isinstance(args["ids"], list) or not args["ids"] or
                                  any(not isinstance(i, str) for i in args["ids"])):
                invalid("ids must be a nonempty list of shape IDs")
            if "bounds" in args:
                b = args["bounds"]
                if (not isinstance(b, dict) or any(not is_finite_number(b.get(k)) for k in ("x", "y", "w", "h"))
                    or b["w"] <= 0 or b["h"] <= 0):
                    invalid("Bounds must be finite with positive width and height")
        if action == "reveal":
            shape_id = args.get("shapeId")
            if not isinstance(shape_id, str) or not shape_id.startswith("shape:") or not shape_id[6:]:
                invalid("Specify a shape ID")
        if action == "observe":
            for key in ("summary", "includeRichText"):
                if key in args and type(args[key]) is not bool:
                    invalid(f"{key} must be a boolean")
            if args.get("summary") and args.get("includeRichText"):
                invalid("Choose summary or includeRichText")
            limit = args.get("limit", 100)
            offset = args.get("offset", 0)
            if type(limit) is not int or not 1 <= limit <= 500 or type(offset) is not int or offset < 0:
                invalid("Observe requires limit 1-500 and offset >= 0")
            if offset and (not args.get("revision") or not args.get("pageId")):
                invalid("Observe pagination requires revision and pageId")
        if action == "preview":
            if "pageId" in args and (not isinstance(args["pageId"], str) or not args["pageId"].startswith("page:")):
                invalid("pageId must be a page: ID")
            if "part" in args and (not isinstance(args["part"], str) or not args["part"].strip()):
                invalid("Part must be a nonempty string")
            if args.get('format', 'webp') not in ('png', 'webp'):
                invalid("Preview format must be png or webp")
            if 'quality' in args and (isinstance(args['quality'], bool) or not isinstance(args['quality'], (int, float))
                                     or not 0 <= args['quality'] <= 1
                                     or args.get('format', 'webp') != 'webp'):
                invalid("Preview quality must be between 0 and 1 and is only supported for WebP")
            scale = args.get("scale", 1)
            if isinstance(scale, bool) or not isinstance(scale, (int, float)) or not 0 < scale <= 4:
                invalid("Preview scale must be greater than 0 and at most 4")
            if not isinstance(args.get("output"), str) or not args["output"]:
                invalid("Specify a preview output file")
            args["output"] = _preview_path(args["output"], args.get("format", "webp"))
        return args


def _preview_key(output):
    # Use the actual directory even for aliases and images that do not exist yet.
    directory = output.parent.stat()
    name = unicodedata.normalize('NFC', output.name).lower().upper()
    return directory.st_dev, directory.st_ino, name


def _preview_path(filename, image_format):
    # Resolve only the parent so a link at the destination remains detectable.
    try:
        path = Path(filename).expanduser()
        output = path.parent.resolve() / path.name
        if not output.parent.is_dir():
            raise ValueError("Preview output directory does not exist")
        try:
            target = output.lstat()
        except FileNotFoundError:
            target = None
        if target and stat.S_ISDIR(target.st_mode):
            raise ValueError("Preview output must be a file, not a directory")
        if output.suffix.lower() != "." + image_format or ":" in output.name:
            raise ValueError("Preview output must end in ." + image_format + " for the selected format")
        if target and (not stat.S_ISREG(target.st_mode) or target.st_nlink > 1):
            raise ValueError("Preview output must be a regular file without symbolic or hard links")
        if target and (not (target.st_mode & 0o222) or not os.access(output, os.W_OK)):
            raise ValueError("Existing preview output must be writable")
        return str(output)
    except (OSError, ValueError, RuntimeError) as exc:
        raise BridgeError(str(exc), code="INVALID_INPUT", outcome="not_applied") from exc
