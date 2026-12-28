# Style discovery

Open the document first, then read its installed SDK style definitions:

```sh
python3 "<skill-directory>/scripts/bridge.py" --vault <vault> style-spec diagram.md --shape-type geo
```

Python: `bridge.call("style-spec", {"path": "diagram.md", "shapeType": "geo"})`.
This reads the specified bridge Editor; it does not open documents, create shapes,
change history, or save Markdown. It reports `path`, `shapeType`, `pluginVersion`,
and `properties`. Each property is keyed by its shape prop name (such as `fill`)
and contains `styleId`, `values`, `styleDefault`, `shapeDefault`, `nextShapeStyle`.
`properties` and each of these fields are wrapped in an availability object:

```json
{"status":"available","source":"StyleProp.values","value":["none","semi","solid","pattern","fill","lined-fill"]}
```

This is a fill example from plugin 1.32.0, not a fixed list across SDK versions.
`status: unavailable` or `unsupported` includes `source` and `reason` without a
`value`. Non-enum styles have unsupported `values`; an available empty array or
null is distinct from missing information. A missing mapping is reported on
`properties`. Unopened documents fail with `EDITOR_UNAVAILABLE`; unknown shape
types or missing arguments fail with `INVALID_INPUT`. A missing Editor shape
registry fails with `TLDRAW_UNSUPPORTED`.

`styleDefault` comes from StyleProp, `shapeDefault` from ShapeUtil.getDefaultProps,
and `nextShapeStyle` from the dedicated Editor's current creation style. During
creation, next-shape styles override shape defaults, then explicit props override
those values; creation hooks may change them further. This command covers
registered StyleProps, not the complete schema of every shape prop. It reports
no rendering semantics or resolved theme colors. Do not guess unavailable values
or interpret enum names as appearance; inspect a preview when appearance matters.
