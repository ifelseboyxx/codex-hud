# Issue Tracker: GitHub Issues & Local `.scratch/`

## Layout & Conventions

- Public user reports live on GitHub Issues (`ifelseboyxx/codex-hud`).
- Internal specs, wayfinder maps, and implementation tickets live under `.scratch/<feature-slug>/` (gitignored):
  - Feature spec: `.scratch/<feature-slug>/spec.md`
  - Wayfinder map: `.scratch/<feature-slug>/map.md`
  - Tickets: `.scratch/<feature-slug>/issues/<NN>-<slug>.md` (`NN` zero-padded from `01`)
  - Research notes: `.scratch/<feature-slug>/research/<NN>-<slug>.md`

## Status Domains

- Implementation issues use `docs/agents/triage-labels.md` while open and transition to `resolved` once verified.
- Wayfinder decision tickets use `claimed` or `resolved` (absent means open/unclaimed).
