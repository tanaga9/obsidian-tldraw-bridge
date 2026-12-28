# Editor sessions and the Obsidian view

## Session lifecycle

`open <path>` returns session details and the whole-document revision. Use
`observe` for current-page content. Request `open <path> --full` only when all
document records are needed immediately. CLI JSON is compact by default and
`--pretty` adds indentation for human readers.

The bridge uses a dedicated Editor synchronized with the plugin's human GUI
Editors. Human edits change the revision; use bridge edits rather than replacing
embedded drawing JSON on disk.

`create` and `open` reuse a live GUI Editor for SDK initialization. If none is
available, they open one initialization tab. They do not restore a previous tab
or reopen a tab the user closes. Once initialized, continue editing, saving, and
previewing through the dedicated Editor even when the user closes the GUI tab;
tab closure alone calls for no pause or recovery request.
If initialization stops because its tab or window was
closed, report the retained note path rather than repeatedly reopening it.
Showing a diagram in a GUI tab is a separate action, not a prerequisite for edits
or previews.

`close` verifies persistence and disposes the bridge Editor without closing human
GUI tabs. Obsidian restarts discard sessions; use `open` again.

When drawing runtime source changes, replacement waits until every bridge session
has been explicitly closed. While sessions remain, all requests continue using
the existing runtime, including diagnostics, editing and new documents. Updates
never capture, close or reopen sessions automatically, so selected pages and Undo
history stay in their existing Editors. `doctor.pendingUpdate` is `null` when no
update is waiting, or `{reason: "open_sessions", documents: [...]}` while open
sessions defer replacement. Close each document after its work is saved; the next
new request loads the latest source. Reopening is an explicit caller operation.
Retained request IDs remain deduplicated across replacements.

If the source cannot be read, an already loaded runtime remains usable and doctor
reports `{reason: "source_unavailable", error: "..."}`. With no sessions left,
invalid updated source fails validation before replacement; correct it and retry.

On `CREATE_INCOMPLETE`, check `details.cause` and `details.recovery` before
continuing. If `details.sessionPath` exists, use `state` at that path to preserve
the registered session. Opening a renamed note at its new path while the original
session exists will fail. Without a session, verify the retained note's identity
before using `open` and `saved` at its current path. Never repeat `create` blindly.

On `DOCUMENT_PATH_CONFLICT`, stop using the stale path for edits and exports.
Check `details.reason` (`moved`, `missing`, or `replaced`) and `details.currentPath`
when available. Check the request outcome. An edit marked `applied` was made
before the conflict surfaced during save verification. Do not reapply it.
Use `state` at the original path to preserve records, revision and selected page.
A `fileConflict` warning marks an in-memory recovery snapshot. Verify the actual
note separately. Returning the same file to its original path allows `saved`
and `close` again. A replacement at the same path cannot resume the session.
Other documents and diagnostics continue on the existing runtime. An update
remains pending until all sessions can be closed. There is no automatic
file restoration, session transfer or forced disposal. Preserve any needed
in-memory content before deciding how to resolve missing-file sessions or restart.

Treat initialization interrupted by a closed tab or window, and app exits, as
ordinary interruptions. Briefly explain what remains unfinished and any
unconfirmed save; ask the user to reopen Obsidian and the target vault or view
when needed. Do not repeatedly reopen views or retry unavailable connections.
Adapt recovery to the situation with the user; no automatic app restart or fixed
recovery checklist is required. A connection error alone does not establish an
app exit; use [connection diagnostics](connection.md#cli-connection-failures-in-codex) if unclear.

After an Obsidian restart, reopen the retained note and inspect its saved content
before continuing only the remaining work. Receipts and deduplication do not
survive restart: an unavailable receipt does not mean the edit was unapplied,
and reusing its ID cannot prevent a duplicate. If saved content leaves intent
unclear, resolve that with the user rather than replaying the old edit blindly.

## Show a shape in Obsidian

When the user wants to inspect a specific area, use an existing bridge session
and a known shape or frame ID:

```sh
python3 "<skill-directory>/scripts/bridge.py" --vault <vault> reveal diagram.md --shape-id shape:target
```

This brings the drawing tab forward, opens it if needed, and zooms to the
shape. `visibleBoundsInView` reports whether the part visible within ancestor
frames fits in the viewport. The diagram and the bridge session's current page are unaffected.
Use it at the point of handoff when moving the user's view helps. Leave the
view alone during routine edits and previews.
