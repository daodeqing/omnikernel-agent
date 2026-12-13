---
name: cloud-build-omnikernel
description: Step-by-step cloud engineering runbook for building, testing, and packaging OmniKernel Agent (Node 24 Microkernel Daemon, 20ms React/Vite Control & Visual Surface, and optional Tauri v2 native desktop shell). Use when executing Phase 1, Phase 2, or Phase 3 development in Antigravity Cloud or local workspaces.
---

# OmniKernel Cloud Build Runbook

## Step 1: Load Contracts Before Coding
Read these four files in full before creating or editing code:
1. `AGENTS.md` (hard invariants & Windows + Omarchy cross-platform constraints)
2. `docs/ARCHITECTURE_SPECS.md` (exact SQLite DDL, REST/WS schemas, Omarchy theme & launcher specs)
3. `docs/UI_DESIGN_SPEC.md` (Design Tokens, Omarchy live theme sync, Hyprland breakpoints, all 7 page layouts)
4. `docs/TASKS.md` (milestone checklist & verification criteria)

## Step 2: Phase 1 Implementation Order (Dependencies First)
Build in strict bottom-up order so every layer compiles and unit-tests cleanly:
1. **Scaffold (`Phase 1.1`)**: Root `package.json` (ESM, Node >=24, `typescript`, `tsx`, `esbuild`, `ws`, `zod`), `tsconfig.json`, and `web/` Vite + React 19 + Tailwind CSS v4 project.
2. **Storage & Security (`Phase 1.2`)**: `src/storage/database.ts` (`node:sqlite` DDL), `src/storage/session-tree.ts` (`/fork`, ancestry traversal, pruning, checkpoints), `src/runtime/safety-guard.ts`, `src/runtime/pii-redactor.ts`, `src/runtime/screenshot.ts`.
3. **Microkernel Harness (`Phase 1.3`)**: `src/harness/core-tools.ts` (4 atomic tools), `src/harness/tool-registry.ts` (`ToolSearch` lazy zero-schema registry), `src/harness/agent-loop.ts` (`< 1,400` token prompt, `Enter` mid-turn inject, `Tab` queue, cost ledger), `src/harness/handoff.ts` (editable structured handoff).
4. **Providers & Genes (`Phase 1.4`)**: `src/providers/gateway-pool.ts` (`127.0.0.1:8317/v1` default + BYOK + 429 failover + SSE parser), `src/genes/gene-catalog.ts`, `src/genes/orchestrator.ts` (vision/reasoning helper pre-route, planner/executor split, 2–4 model Split Arena + Monitor Judge, `/review` cross-model diff audit).
5. **Authenticated Daemon (`Phase 1.5`)**: `src/daemon/stream-buffer.ts` (ring buffer + `lastSeq` resume), `src/daemon/server.ts` (Bearer token + Origin guard, REST + WS RPC, `/sandbox/:artifactId`, `/mobile` approval view).
6. **20ms Dual-Mode Web Frontend (`Phase 1.6`)**: `MemoMarkdown.tsx` (block-level `React.memo`), IndexedDB session cache, top Token & Cost Microscope, left Agent Manager Inbox + `/fork` Tree Visualizer, center Chat + Warp Command Blocks + `Enter`/`Tab` Dual Composer + Inline Plan Reviewer + Editable Handoff Modal + Split Arena, right Live Visual Sandbox + Before/After Snapshot Slider + Review Queue Inline Diff + Gene Matrix Drawer. Default view: **Engineer Control Mode (`control`)** with 1-click toggle to **Creator Visual Mode (`visual`)**.
7. **Desktop Launcher & Mobile Companion (`Phase 1.7`)**: `scripts/launcher.mjs` + `start-desktop.bat` + `web/mobile.html` (or `/mobile` route) with QR code & one-time LAN token.
8. **End-to-End Automated Verification (`Phase 1.8`)**: `scripts/verify-phase1.mjs` exercising real Daemon, real SQLite, real auth, real `<1,400` token assertion, real `/fork`, real stream resume, real safety block, real PII round-trip, real headless screenshot fallback.

## Step 3: Track B — Tauri v2 Native Packaging (When Requested or in Phase 2/3)
1. Scaffold `src-tauri/` wrapping the built `web/dist` frontend and spawning the bundled Node 24 Daemon sidecar (or embedding daemon lifecycle management).
2. Ensure `.github/workflows/release-desktop.yml` compiles cleanly on `windows-latest` (`.exe` / NSIS) and `ubuntu-latest`.

## Step 4: Final Quality Gate
Always run and confirm exit code `0`:
```bash
npm run typecheck
npm run build
node scripts/verify-phase1.mjs
```
Update completed checkboxes in `docs/TASKS.md` and produce a concise summary of test results.
