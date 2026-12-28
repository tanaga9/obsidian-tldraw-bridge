# Evaluation files

The local CLI sends evaluation code through a closed UTF-8 temporary file and a
short argv bootstrap. Obsidian reads the file, attempts to remove it, and evaluates
its contents even if that cleanup fails. The sender also retries cleanup after an
acknowledged response. Files are removed when the CLI process cannot be started. Runtime requests, revisions and request IDs keep their normal meaning;
the temporary filename is not part of request identity.

Each evaluation reply carries a fresh transport token. After the matching complete
reply is received, the sender gives its CLI child a short exit grace, then reaps
that child if it remains alive. Obsidian and any dispatched bridge job continue
normally. A reply reporting a running job still requires polling; receipt status
and persistence verification remain authoritative. Missing, partial or mismatched
replies keep the normal timeout and unknown-outcome recovery behavior. Plain CLI
commands without evaluation framing still wait for normal process exit.

If delivery is unacknowledged, including a timeout or empty output, an unread file may remain.
Errors include `details.evaluationFiles` when tracked files remain, including all
unacknowledged dispatch/poll files at the final request timeout. Consumed files are
removed from that list. A delayed receiver
can still consume it; use request status/recovery before abandoning that attempt.
If the attempt is abandoned and no receiver can still execute it (for example after
Obsidian has exited), its remaining evaluation file can be removed. Do not replay
an evaluation file manually: it may contain an edit with a retained request ID.
