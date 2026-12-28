# Vault selection and connection

## Vault enumeration

`vaults` is a global CLI command and does not require `--vault`:

```sh
python3 "<skill-directory>/scripts/bridge.py" vaults
```

Python: `from obsidian_tldraw_bridge.api import list_vaults; list_vaults()`.
It runs official `vaults verbose`, then inspects each registered path without
opening vaults, loading plugins, or writing files. Each `vaults` array entry has
`name`, `path`, and `tldraw` with `status`, `version`, `enabled`, `configDir`,
`source: filesystem`. Preserve distinct paths even when names coincide.

`status` is installed (valid manifest with id tldraw/version and a main.js file),
not_installed (no tldraw plugin folder), incomplete (invalid/missing installation
files), or unknown (vault/config/plugin cannot be inspected). Incomplete/unknown
results include `reason`; they do not prevent other vaults from being listed.
`enabled` independently describes whether community-plugins.json lists tldraw;
a missing file means false. A malformed/unreadable file gives null and
`enabledReason`. An unavailable vault/config gives null with the overall reason.
Version is null when it cannot be determined.

The inspected folder defaults to `.obsidian`; `--config-dir <folder-name>` or the
Python `config_dir` argument selects an explicit alternative for every listed
vault. The active GUI configuration folder is not inferred. Status is scoped to
the returned configDir. Saved activation is not proof of runtime loading or API
support: use `doctor` after selecting a vault. Never treat unknown as uninstalled.
`--obsidian` and `--timeout` apply; `--vault` and `--request-id` are rejected.
Global enumeration failures return `VAULT_DISCOVERY_FAILED`/`not_applied` instead
of a misleading empty list. Enumeration uses the existing CLI discovery and
file-backed output capture. Timeout bounds the CLI subprocess; filesystem checks
run afterward and depend on local/cloud filesystem responsiveness.

## CLI discovery and connection diagnostics

Use a vault name or ID for `--vault`. Filesystem paths are rejected before CLI
execution; resolve a user-supplied path against `vaults verbose` and confirm the
intended registered vault when ambiguous. Runtime dispatch, receipt queries and
cleanup verify the connected app's vault name/ID before loading the runtime.
A mismatch returns `VAULT_MISMATCH`; it does not establish the outcome of a
previous attempt in another vault.

CLI selection uses `--obsidian`, then `OBSIDIAN_CLI`, then PATH registrations,
then standard installation locations. An explicit override does not silently
fall back. On macOS, discovery checks `obsidian` then `obsidian-cli` on PATH.
A legacy GUI registration selects the CLI in that app bundle;
`/Applications/Obsidian.app/Contents/MacOS/obsidian-cli` is the fallback.
Custom installations use an explicit official CLI path.

On Windows, discovery prefers `Obsidian.com`, maps a PATH GUI registration to
the same installation's `.com`, and searches the per-user
`LOCALAPPDATA/Programs/Obsidian` and system `ProgramFiles/Obsidian` locations.
An explicit `Obsidian.exe` is rejected; select `Obsidian.com` instead.

Run `doctor` when connection setup is uncertain. Successful results retain the
runtime doctor fields and add `checks` for CLI discovery, evaluation connectivity,
vault identity, plugin availability/support and runtime response. Failures report
`details.stage` and completed checks when available. `CLI_NOT_FOUND` identifies
discovery failure; `CLI_EXECUTABLE_REQUIRED` identifies an explicit Windows GUI;
`CLI_DISABLED` identifies the official disabled-CLI message;
`CLI_CONNECTION_FAILED` covers a failed or missing diagnostic response;
`TLDRAW_UNAVAILABLE` asks to install/enable the plugin; `TLDRAW_UNSUPPORTED`
reports missing required APIs in `details.missingCapabilities`, not an unrecognized version.
`doctor` and `capabilities` report `supported` from the core plugin API checks,
plus `testedPluginVersions` and `versionTested` as testing information only.
Both also return `pluginUpdate: {latestKnownVersion, available}`. The version is
the stable Obsidian tldraw plugin release known when this bridge package was
maintained, independent of its tested-version list. `available` is true for an
older installed stable version, false for the same or a newer stable version,
and null for a missing or unrecognized version (including prereleases).
Comparison uses numeric major/minor/patch components. This is advisory, does not
change `supported`, and performs no network lookup. Follow the entry Skill's
update-notice guidance; do not interpret false as proof of being current online.
If `doctor` rejects missing plugin APIs with `TLDRAW_UNSUPPORTED`, its error
details retain `pluginVersion` and `pluginUpdate`. Use those for the same short
update aside; the error still prevents work that requires the missing APIs.
Opening checks basic reading and persistence APIs; editing and image export check
their additional APIs when used. An existing live Editor can be reused without
the view-opening API. API presence does not guarantee behavioral compatibility.
A connection failure alone does not prove
that Obsidian is stopped: check local execution permissions as described below.

`open` reports `EDITOR_UNAVAILABLE` if the initialization tab or window closes
before its SDK construction data can be used. It is not reopened automatically.
For `CREATE_INCOMPLETE`, follow [session recovery](sessions.md#session-lifecycle).

`--timeout` is one client wait budget for doctor probing (if requested), dispatch,
polling and best-effort automatic receipt cleanup. Each CLI invocation receives
only the remaining budget. If cleanup has no budget left, the completed result
still succeeds and the receipt can remain retained. The budget does not cancel
already delivered work in Obsidian. On an unknown outcome, recover using the same
request ID; increasing the timeout does not make blind retries safe.
An explicit `RUNTIME_BUSY` / `not_applied` admission refusal is retried at most
three times with the same request ID and arguments, within this budget. Poll
failures, accepted-job failures, unknown outcomes and `BODY_EDITOR_OPEN` are
not retried automatically. Exhaustion returns the original refusal.

## CLI connection failures in Codex

```text
The CLI is unable to find Obsidian. Please make sure Obsidian is running and try again.
```

Codex sandbox restrictions can cause this message even while Obsidian is running.
The same `obsidian-cli vaults verbose` command has been verified to fail inside
the sandbox and succeed outside it. Restricted local interprocess communication
is the likely mechanism; the message alone does not establish that Obsidian is stopped.

If the command works in the user's terminal, check the agent's execution permissions
before recommending an app restart or CLI reconfiguration. Where permitted, use the
execution tool's approval/escalation mechanism to retry this read-only command
outside the sandbox. Do not bypass restrictions or replay edits blindly; use request
status/recovery for uncertain mutations. If escalation is unavailable, explain the
restriction and ask the user to run the diagnostic command.
