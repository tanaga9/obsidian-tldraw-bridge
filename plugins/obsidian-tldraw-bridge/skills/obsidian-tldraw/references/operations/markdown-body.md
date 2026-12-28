# Markdown body edits

Use Markdown outside the drawing data block for supporting prose or Agent context
such as rationale, working notes, and unresolved questions. The drawing view shows
the diagram; users need the **View as markdown** action to read this prose. Keep
information users need to see in the diagram or the response as well.

For a new note, supply optional initial prose with `create <path> --body-input
<body.txt>`; nonempty prose must end in a newline. It is written before opening
the editor, using the same conflict checks. If initialization fails after file
creation, inspect the retained path and request status rather than recreating it.
Follow [session recovery](sessions.md#session-lifecycle), inspect the body and saved drawing,
and complete only missing work. If prose is still needed, finish and save the drawing, close the bridge
session, then update the prose with the current file hash when no editors remain.
Do not close the user's tabs without authorization. If a tab blocks the update,
continue other work and report the outstanding prose. Reopen and verify the saved
drawing and prose after updating; export the drawing when required.

Use `markdown-body <path>` to read prose and the SHA-256 hash of the entire file.
Use `markdown-body-update <path> --file-hash <hash> --input <body.txt>` to
replace only that prose, preserving frontmatter and the drawing block. Nonempty
body input must end in a newline. This operation uses Obsidian's `vault.process`
and rejects stale hashes or notes with an open bridge session, tldraw store, or
Markdown/tldraw editor. `BODY_EDITOR_OPEN` reports `blockers` for the bridge session, tldraw store, and the number of tldraw and Markdown views. It never closes an editor automatically. Re-read after a
conflict; on an uncertain outcome inspect the file and request status before retry.
Use a unique request ID for consequential changes.

These checks reduce races but do not lock out external writers or an editor opened
after the check. A file hash covers prose and drawing bytes at the process callback,
not future saves. Do not treat prose or its hash as evidence of a saved drawing
revision or successful image export. The prior quiet-period method remains a
fallback only when the atomic API is unavailable; it cannot guarantee isolation.
