# Gemini / Antigravity Workspace Rules

This workspace inherits all engineering invariants, security redlines, and verification gates defined in [`AGENTS.md`](./AGENTS.md).

## Execution Priorities in Antigravity Cloud
1. Follow `docs/TASKS.md` sequentially from Phase 1.1 through Phase 1.9 before starting Phase 2 or Tauri v2 packaging.
2. Keep frontend bundle fast and clean: implement block-memoized Markdown rendering (`web/src/components/MemoMarkdown.tsx`), IndexedDB local session caching, and `lastSeq` WebSocket resumable streaming per `docs/ARCHITECTURE_SPECS.md`.
3. Never mock away core logic in verification tests: `scripts/verify-phase1.mjs` must spin up the real Daemon HTTP/WS server on an ephemeral port, hit real SQLite storage, verify `< 1,400` cold-start token budget, test real `401` auth rejection, test real `/fork` tree isolation, test real `safety-guard` blocking, and test real PII redaction round-trips.
4. Update checkboxes in `docs/TASKS.md` as each milestone is implemented and verified.
