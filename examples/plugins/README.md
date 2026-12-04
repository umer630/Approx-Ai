# Approx plugin packages

A plugin is a `.zip` with `approx-plugin.json` at the top (or inside one top folder). Install it in
**Settings → Plugins → Install from file**. There is no public plugin marketplace.

```json
{
  "schema": 1,
  "id": "release-helper",            // 2–48 lowercase letters, digits, hyphens
  "name": "Release helper",
  "version": "1.0.0",                // x.y.z; updates must be newer
  "description": "…",
  "author": "…",                     // optional
  "permissions": ["skills", "commands"],   // also "connector:<id>" (github, google-drive, gmail, google-calendar, google-meet, slack)
  "skills": ["skills/checklist/SKILL.md"],
  "commands": [{ "name": "release-notes", "description": "…", "prompt": "commands/release-notes.md" }],
  "connectors": []                   // optional; each needs "connector:<id>"
}
```

Rules enforced by the server:

- Every component needs its permission declared; unknown permissions are refused.
- Installing stores the plugin **off**. Enabling means accepting exactly its declared permissions.
- An update that asks for new permissions is switched off until you approve it again.
- Skills from a plugin are managed by the plugin (not editable separately); disabling or removing the plugin removes them.
- `/command` in chat uses the command's prompt for that one answer, with a visible "Running /command" status.
- Scripts are **inspected and never executed**: risky patterns (pipe-to-shell, `rm -rf`, `eval`, child processes,
  credential paths, network calls, obfuscation) are listed with line numbers.
- ZIP safety: max 2 MB package, 200 files, 512 KB per file, 8 MB unpacked, compression ratio ≤ 100; no path
  traversal, symlinks, encrypted entries or binary/executable files.

Build the example: `cd examples/plugins/release-helper && zip -r ../release-helper.zip .`
