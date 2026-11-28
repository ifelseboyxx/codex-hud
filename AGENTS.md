# AGENTS.md

- **依赖边界**：使用 `pnpm` 与 Node 标准库（`^22.20.0 || >=24.0.0`）；运行时保持零外部 `dependencies` 与零 `optionalDependencies`，新增开发依赖前须核查供应链策略（`pnpm-workspace.yaml`）。
- **验证门禁**：改动源码、脚本、清单或校验配置后必须跑通 `pnpm verify`（零错误、零警告；快速迭代可用 `pnpm check:fast`，自动格式化并验证可用 `pnpm verify:fix`）。
- **安全与只读红线（不可妥协）**：
  1. **零凭据接触**：严禁读取或引用 `~/.codex/auth.json`、`config.toml`、`shell_snapshots/`、`.codex-global-state.json`、`OPENAI_API_KEY`、`CODEX_API_KEY`、OS 钥匙串命令，以及任何网络 API（全量 `src/` 静态封禁）。
  2. **Codex Home 严格只读**：热路径绝不向 `~/.codex/` 执行写入或加锁；严禁对宿主目录直接调用 `DatabaseSync(..., { readOnly: true })` 或 `?mode=ro`（实证会遗留 `-shm`/`-wal`），受限 `state_*.sqlite` 须经 `src/platform/sqlite-readonly.ts` 隔离拷贝读取；严禁接入 `app-server` / `ipc` socket。
  3. **自有状态移出 Codex Home**：配置、缓存、锁与 `0o600` 快照统一写入 **Hud Home**（`0o700` 目录 / `0o600` 文件）；仅 `src/cli/installer/hooks-config.ts` 可在显式 `wire`/`unwire` 中尾部追加或按 **Hook Ownership** 回收 `~/.codex/hooks.json`，且严禁使用 `--dangerously-bypass-hook-trust`。
  4. **终端防注入与最小隐私暴露**：外源文本经 `sanitizeTerminalText` 净化、tmux 渲染面转义 `# -> ##`，解析边界流式丢弃原始 prompt、tool_input 与 tool_response。
- **架构与目录即分层**：严格遵循单向层矩阵（`domain/` -> `platform/` -> `collectors/` -> `render/` -> `mcp/` & `cli/` -> `*-entry.ts` & `index.ts`），零循环依赖，`domain/` 与 `render/` 传递纯函数且零隐式 `process.*` / `Date.now()` / `new Date()`；`main` 分支永不提交 `dist/`（ADR-0001）。
- **提交授权**：未经用户明确指令不执行 `git commit` / `git push`，改动默认停留在工作区待审阅；获授权后按 `.commitlintrc.cjs` 规范提交。

## References

- 审查判断规范（阳性对照、symlink 校验边界、并发与 5 面一致性、兼容日落标签）：`CODING_STANDARDS.md`
- 领域统一词汇与 ADR 纪律：`docs/agents/domain.md` -> `GLOSSARY.md` / `docs/adr/`
- 分层契约、状态所有权与 14 项机器门禁：`docs/architecture.md`
- Codex CLI 0.172+ MCP / Rollout / SQLite / Hooks 宿主契约：`docs/host-contracts.md`
- 多 Agent 并行 `git worktree` 协作与无冲突切分规范：`docs/agents/parallel-worktree.md`
- `.scratch/<feature>/` 规格与工单跟踪：`docs/agents/issue-tracker.md` / `docs/agents/triage-labels.md`
