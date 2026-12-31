# Changelog

## Unreleased

## 0.3.0 — 2026-12-31

### Added

- `/fusion-report` shows operational measurements for the current session
  without a model call. Available measurements depend on the host.

### Changed

- Delegation briefs now always state the goal, scope, stop conditions and return contract.
- OpenCode and Pi worker status now includes concise tool targets; delegation
  guidance cancels drifting workers before corrected reassignment.
- Healthy minute checks no longer wake idle owners. Quiet workers receive one
  progress request per unchanged interval, with increasingly spaced owner alerts.
- Workers combine authorized edits and focused checks, report compact evidence,
  and coordinate independent assignments. The lead owns diagnosis and review.
- Copilot CLI: the Fusion lead profile now has a `tools:` allowlist (view, glob, edit,
  task and worker controls, skill, ask_user, todo), a "Tool contract" with exact call
  templates, and a much shorter prompt (the reviewer contract and duplicated worker
  lifecycle text are gone from the lead). Guard denials include a correct example call.
  The lead may use `glob` to list file names; content search stays with the sidekick.
- Shared delegation briefing: the lead delegates any precisely scoped task that does not
  need lead-level judgment (cheaper sidekick), keeps ambiguity, design, diagnosis,
  security calls, integration and review, and does trivial edits itself. Adds rules for
  parallel writers and for verifying a coding sidekick's changes.
- The lead's briefing no longer embeds the reviewer contract on any host.
- OpenCode and Pi: the lead may list file names (`glob` / `find`) like the Copilot lead,
  and its tool list is now an allowlist, so MCP and other third-party tools are no longer
  offered to the lead (sidekicks keep them). Pi restores the previous tool set when
  Fusion is turned off.

### Fixed

- Copilot CLI: Fusion workers start with `timeout: 0` instead of `mode`.

## 0.2.2 — 2026-11-16

### Fixed

- OpenCode: sidekicks, advisors and reviewers start again on OpenCode 2.3. Its native
  `subagent` tool no longer has a `background` argument (subagents always run in the
  background), and the plugin rejected every launch that omitted it.
- Copilot CLI: the Fusion guard extension starts again on Copilot CLI 1.0.112. That
  version runs extensions sandboxed, so imports from the shared folder failed.
  `git-command.mjs` now lives in the extension folder and `supervisor-core.mjs` is a
  tested copy of `shared/supervision.mjs`.
- Copilot CLI: recognize the packaged Fusion lead when the sandbox cannot read the
  plugin's agents folder.

### Added

- Tests that load a copy of the extension folder on its own, and that
  `supervisor-core.mjs` matches `shared/supervision.mjs`.

## 0.2.1 — 2026-10-26

### Fixed

- Load the Pi extension on bundled Pi builds (1.4.0). The Fusion viewer no longer
  resolves `@earendil-works/pi-tui` from disk through `pi-coding-agent`; it imports
  the host-provided package directly, which works on Pi 1.3.0 and 1.4.0.
- Declare `@earendil-works/pi-tui` as an optional peer dependency.

## 0.2.0 — 2026-10-16

### Added

- Optional Pi sandbox tool handoff for new and resumed Fusion workers, including
  nested read-only evidence workers. A missing provider or incomplete tool
  replacement refuses execution rather than falling back to host tools.

### Fixed

- Register OpenCode's bundled Fusion agents when the plugin loads, so new roles
  are available after package updates without installing separate agent links.
- Use native Git package install/update instructions for OpenCode and Pi.
- Restore the selected context limit before inference with Pi 1.3.0's earlier
  busy-session state, while retaining running-turn and model-choice guards.
- Recognize tiered model pricing in usage reports without recalculating stored
  costs or treating token thresholds as prices.

### Security

- Update the plugin SDK, UI runtime and Pi development SDKs to remove the reported
  serializer, telemetry, HTTP-cache and brace-expansion dependency advisories.
