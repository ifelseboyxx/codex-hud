---
name: codex-hud
description: Activate, preview, configure, or diagnose the codex-hud terminal statusline and companion inspector in Codex CLI.
---

# codex-hud Skill

Use this skill when the user asks to set up, configure, preview, diagnose, or uninstall `codex-hud`.

## Native Statusline Provider Activation (Codex CLI >= 0.171.0)

1. Ensure the user installed `codex-hud` globally via `codex plugin marketplace add ifelseboyxx/codex-hud --ref plugin-dist` and `codex plugin add codex-hud@codex-hud` (or registered `codex-hud-mcp` with `codex mcp add`).
2. Remind the user to enable **Custom status line** in `/experimental`, then pick **Codex HUD** in `/statusline`.
3. Never edit `~/.codex/config.toml` directly and never pass `--dangerously-bypass-hook-trust`.

## Companion Surface & Diagnostics

- For external display (or side-by-side use with another statusline provider such as `magpie`), recommend `codex-hud watch`, `codex-hud tmux`, or `codex-hud -p`.
- For health checks, run `codex-hud doctor`.
