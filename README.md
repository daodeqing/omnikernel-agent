# OmniKernel Agent (`omnikernel-agent`)

> **Zero-Bloat Microkernel Agent Client OS** — A next-generation, local-first, cross-platform AI Agent Client that synthesizes the verified best practices of **29 leading 2026 AI clients** (backed by 785,269 real community posts from Feedback Bench 1.1) without turning into a bloated Electron monolith.

[![CI](https://github.com/daodeqing/omnikernel-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/daodeqing/omnikernel-agent/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

---

## Core Design Philosophy

1. **Microkernel Cold Start (`< 1,400 Tokens`) + Lazy `ToolSearch` Bus**: Inspired by Pi (`pi.dev`) and Claude Code. The core loop ships with only 4 atomic tools (`read_file`, `write_file`, `edit_file`, `run_shell`). All advanced capabilities ("Genes") and MCP tools stay at **0 initial Schema Tokens** until dynamically loaded on demand.
2. **Low Review Tax by Design**: Combines Codex's mid-turn gentle steering (`Enter` to inject mid-turn, `Tab` to queue next turn), Kiro/Antigravity's inline-annotated plans, Amp's editable structured Handoff (replacing lossy black-box compaction), Warp's block command outputs, and heterogeneous cross-model `/review`.
3. **Dual-Mode Surface (Zero Forced Tradeoffs)**: Defaults to **🛠️ Engineer Control Mode (掌控态)** (Async Agent Inbox, Pi `/fork` Session Tree, Inline Diff Review Queue, Token/Cost Microscope) with a 1-click toggle to **🎨 Creator Visual Mode (创造态)** (SEP-1865 / Live Artifact interactive sandbox, 0-token headless snapshots, 1-click Pop-out Desktop App).
4. **Sovereign Multi-Model Routing (`8317` CLIProxyAPI Native)**: First-class support for local OpenAI-compatible multi-account gateways (`http://127.0.0.1:8317/v1`) and any BYOK provider with automatic HTTP 429 failover, ChatWise-style pre-routing (vision/reasoning helper), Msty-style 2–4 model Split Arena + Monitor Judge, and reversible local PII/secret redaction.
5. **Dual-Track Native Delivery (Windows + Omarchy Linux + macOS, Zero Electron Bloat, Zero Telemetry)**:
   - **Track A (Instant Cross-Platform)**: Lightweight Node.js v24 authenticated Daemon (`node:sqlite`, resumable WS streams) + 20ms React/Vite UI (IndexedDB local-first + block-memoized Markdown) + frameless Chrome/Edge `--app` desktop launcher (with native `--ozone-platform=wayland` on **Omarchy / Hyprland**, live `~/.config/omarchy/current/theme/colors.toml` theme sync, Walker `.desktop` & `systemd --user` integration) + LAN QR Mobile Approval Companion.
   - **Track B (Native `.exe` / Linux `.AppImage` via CI)**: GitHub Actions automated **Tauri v2** native desktop compilation (Windows `.exe`/NSIS, Linux/Omarchy `.AppImage`/`.deb` + Arch `PKGBUILD`, macOS `.dmg`).

---

## Repository Blueprint (Antigravity Cloud Ready)

This repository is pre-configured for autonomous end-to-end coding, testing, and compilation in **Antigravity Cloud**:

| File | Purpose |
| :--- | :--- |
| [`AGENTS.md`](./AGENTS.md) & [`GEMINI.md`](./GEMINI.md) | Auto-discovered architecture invariants, security redlines, Windows + Omarchy cross-platform rules, and verification gates |
| [`.agents/skills/cloud-build-omnikernel/SKILL.md`](./.agents/skills/cloud-build-omnikernel/SKILL.md) | Step-by-step cloud execution skill for Phase 1 → Phase 2 → Phase 3 |
| [`docs/UI_DESIGN_SPEC.md`](./docs/UI_DESIGN_SPEC.md) | Complete UI/UX design system, semantic tokens, live Omarchy `colors.toml` theme sync, Hyprland tiling breakpoints, and all 7 page wireframes |
| [`docs/IMPLEMENTATION_PLAN.md`](./docs/IMPLEMENTATION_PLAN.md) | Complete 8-dimensional architectural & phased delivery plan |
| [`docs/ARCHITECTURE_SPECS.md`](./docs/ARCHITECTURE_SPECS.md) | Unambiguous SQLite DDL, HTTP/WS RPC schemas, ToolSearch contract, and UI state machine |
| [`docs/CLIENT_BENCHMARK_MATRIX.md`](./docs/CLIENT_BENCHMARK_MATRIX.md) | Curated practical features & pitfalls across 29 leading 2026 AI clients (Top-10 ≤8, Tier-2 ≤4) |
| [`docs/TASKS.md`](./docs/TASKS.md) | Atomic implementation checklist with exact automated acceptance checks |
| [`docs/CLOUD_PROMPT.md`](./docs/CLOUD_PROMPT.md) | Copy-paste launch prompts to start Antigravity Cloud immediately |
| [`docs/references/2026-ai-client-panorama-report.docx`](./docs/references/2026-ai-client-panorama-report.docx) | Original 29-page 2026 AI Client Panorama Research Report |
| [`.github/workflows/ci.yml`](./.github/workflows/ci.yml) | Cross-platform CI (`ubuntu-latest` + `windows-latest`) on Node.js 24 |
| [`.github/workflows/release-desktop.yml`](./.github/workflows/release-desktop.yml) | Automated Tauri v2 native desktop installer compiler (Windows `.exe` / Linux / macOS) |

---

## Launching in Antigravity Cloud

1. Open this repository (`daodeqing/omnikernel-agent`) in **Antigravity Cloud**.
2. Copy the Phase 1 launch prompt from [`docs/CLOUD_PROMPT.md`](./docs/CLOUD_PROMPT.md) and send it.
3. The Cloud Agent will automatically read `AGENTS.md`, `docs/ARCHITECTURE_SPECS.md`, and `docs/TASKS.md`, implement Phase 1 end-to-end, run the full automated verification suite (`verify-phase1.mjs`), and push green CI commits.
4. Once `src-tauri/` is added (Track B), trigger the **Build & Release Desktop (Tauri v2)** workflow in GitHub Actions to download the compiled Windows `.exe` installer directly from Artifacts / Releases.

---

## License

MIT License — see [`LICENSE`](./LICENSE).
