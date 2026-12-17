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
   - **Track B (Native `.exe` / Linux `.AppImage` via CI)**: GitHub Actions automated **Tauri v2** native desktop compilation (Windows NSIS, MSI and portable ZIP, Linux/Omarchy AppImage, DEB, Arch package and portable TAR.GZ). The Windows ZIP includes Node.js and the PTY helper and requires the [Microsoft WebView2 Runtime](https://developer.microsoft.com/en-us/microsoft-edge/webview2/).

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
| [`.github/workflows/release-desktop.yml`](./.github/workflows/release-desktop.yml) | Automated Tauri v2 native desktop installer compiler (Windows and Linux/Omarchy) |

---

## Implemented Capabilities Overview (Phase 1–3 + Incremental Waves 1–10)

All optional capability packs keep **0 cold-start Schema Tokens** (lazy `ToolSearch` registration). Optional integrations that touch external networks, desktop input, audio devices, or third-party protocols ship **disabled by default (`enabled: false`, zero idle egress, zero telemetry)** until explicitly enabled by the user.

| Layer / Wave | Capabilities | Default State & Security Invariant |
| :--- | :--- | :--- |
| **Phase 1 Core** | `< 1,400` token microkernel (`read_file`, `write_file`, `edit_file`, `run_shell`), SQLite session tree (`/fork`), `SafetyGuard` + Checkpoint Undo, local PII redaction, `8317` multi-key failover pool, dual-mode UI (Control / Visual), Omarchy live `colors.toml` sync, LAN Mobile QR companion | Core ON; `127.0.0.1` + 256-bit Bearer + `Origin` check; `0` telemetry |
| **Phase 2 & 3** | Lazy Git Worktrees (NTFS Junction / symlink `node_modules`), hot-reload TS extensions (`/reload`), 3-layer deterministic Hooks, YAML Recipes, isolated Script Mode, Tauri v2 native desktop shell, ACP CLI workers, auto-sleeping LSP, dormant transparent local RAG | Lazy / dormant by default (`0` idle RAM / `0` cold-start tokens) |
| **Wave 1** | Verifiable execution kernel, `RoleRequestService` explicit routing, micro-USD budget pre-reservation, RBAC principal isolation, Recipe v2 | Core ON; zero silent model upgrades |
| **Wave 2** | Streaming chunked uploads, large tool output spill objects, versioned document citations & parser adapter (Docling / CLI) | Lazy on demand |
| **Wave 3** | Declarative `SKILL.md` trust verification, `/grill-me` structured interview, controlled `/research` web search, cross-session long-term memories | `/research` web search **default OFF** (explicit domain allowlist) |
| **Wave 4** | Local task scheduler, read-only `/swarm` investigation, isolated browser automation & Freefall streaming action DSL with physical takeover yield | Browser / automation **default OFF**; high-risk actions require `SafetyGuard` |
| **Wave 5** | Reconnectable PTY terminal (zero Node C++ native addons; Rust `portable-pty` helper / controlled process bridge, Takeover clears queued agent input, password masking), Freefall-style **LivePilot** desktop sidecar (`live_pilot`), pluggable offline **Voice Input** (`voice_input`) | `live_pilot` & `voice_input` **default OFF**; double-`Esc` kill switch; voice inserts into draft only (never auto-sends) |
| **Wave 6** | `/honest` (`/strict`) truthfulness & blocker-first mode + `[STRICT_HONESTY_SIGNAL]`, **Repo Symbol Map** (`repo_map` reusing LSP with honest degraded fallback), **Local Model Residency & Idle TTL** (`local_model_lifecycle`, strict client-ownership eviction), Unified Settings Center | `/honest` **default OFF** (`0` cold-start token tax); `repo_map` & `local_model_lifecycle` lazy |
| **Wave 7** | **IM External Task Entry** (`im_bridge`: Telegram long-polling / Discord / Webhook, single-use pairing, allowlist, crash-safe atomic cursor, inbox drafts), **A2A v1.0 Remote Bridge** (`a2a_bridge`: shared `contextId`, cross-task artifact isolation, `needs_reconcile` cancel), **MCP Apps** (`mcp_apps`: read-only `ui://` sandboxed iframe with strict CSP + per-render `nonce` + plain-text fallback) | `im_bridge`, `a2a_bridge`, `mcp_apps` **all default OFF (0 idle egress)**; IM receives `403` on approvals; master Bearer token never sent to A2A endpoints or MCP App sandboxes |
| **Wave 8** | Current-branch search and question history (Ctrl/⌘+F), `/btw` temporary text questions, `/skill:name` trusted skills, optional Ctrl/⌘+Enter and repeated-call approval | [Selection and verification](./docs/WAVE8_SELECTION.md). Side questions use the configured model and budget. Only the current turn receives the selected skill. |
| **Wave 9** | Searchable desktop preferences, broadcast mode, reading controls, alerts, paste protection, custom instructions, explicit routing, budget and output limits, per-action review, bounded swarm and voice adapters | [桌面设置、旧版问题和验证边界](./docs/WAVE9_DESKTOP_AUDIT.md). Open `/desktop` for screen sharing or `/settings` for providers. Search inside Settings with Ctrl/⌘+F. |
| **Wave 10** | Selected-window control, isolated browser actions, skill folders, a local Responses preset, temporary chats, key bindings and system themes | [Desktop settings, selection and verification](./docs/WAVE10_DESKTOP_AUDIT.md) |
| **Wave 11** | Projects, standalone chats, per-chat models and reasoning, archive, grouped settings, reading and device preferences | [Desktop scope, protocol support and verification](./docs/WAVE11_DESKTOP_AUDIT.md) |

### Desktop 0.3.5

- In **Data controls**, preview eligible chats, filter by project and confirm a selection. Undo the last batch on the same page or restore individual chats from **Archived chats**. Active, pinned and busy chats stay in place.
- In **General**, choose automatic language detection or require Ctrl/⌘+Enter only for multiline messages. Press Ctrl+U in the main composer to choose files. Reassign this shortcut in **Keyboard shortcuts**.
- In **Appearance**, copy a theme or paste an OmniKernel theme JSON into the preview. Save to apply it. Appearance and notification reset preserves your other preferences.

- If you send while saving a model, reasoning level or permission, the composer waits for confirmation. Press Escape or choose **Cancel send** to keep the draft. Changing the draft or switching chats cancels the pending send. If saving fails or takes more than ten seconds, check the selection and send again.
- Under **Settings → Appearance**, enable **Separate light and dark modes** to edit each mode's colors, interface typeface, weight, text and code fonts, and sizes. Turning it off restores the shared fonts and keeps both sets for later. Omarchy keeps the shared fonts.
- A refreshed model list keeps the saved choice visible, even when the provider no longer lists it. You can choose a replacement from the saved list after a failed request. A successful test updates the open provider panel immediately.

- Use **Settings → Appearance → Broadcast mode** before sharing this window. Review the masked draft before sending. Entering this mode disconnects selected windows. The session keeps its history and other tool permissions. Personal instructions and memory tools are omitted from broadcast turns.
- **Settings → Personalization** controls reply style, pausing instructions, reasoning effort, output and context limits, busy sends, memory access, side questions and read-only worker limits. The default side question may reference recent branch text. Disable that option to send only the new question.
- Choose **New project** to use an existing folder or a separate empty one. **New standalone chat** uses the folder in General. Choose a model and supported effort beside Send. A fixed level overrides Persistent mode. Changing models clears the chat's level.
- **Settings → General** includes startup, auto-archive and the levels shown in the picker. Fast mode requires separate rates for an explicit provider and model. Persistent mode is opt-in for GPT-6.3 Astra over Responses. The task remains subject to approvals, the daily budget, model output limits and the agent step cap.
- **Settings → Model providers** accepts an OpenAI base URL with or without `/v1`. For local ECPA use a proxy-issued client key and the protocol served by the proxy. The preset uses Responses. An existing OpenAI-compatible Chat Completions endpoint also supports ordinary chat. Keep the key in memory to discard it when the service stops. Otherwise the key is saved locally without additional encryption. A successful model list does not establish chat access. Save the gateway and model first, then use the separate single-message check if you accept a possible charge. The daily text budget is shared and estimated.
- Open **Settings → Tools** to review skill folders (`/skills`), operate an isolated browser (`/browser`) or choose a supported Windows window (`/computer`). Each desktop input requires local confirmation. The browser driver needs Chrome, Chromium or Edge. Without OS network isolation it works only on approved loopback pages.
- Start a separate text chat with `/temporary`. Closing it discards local text but keeps the usage record. Choose keyboard shortcuts with `/keybindings`. Search settings by name or key combination.
- Get branch builds from [Release Desktop](https://github.com/daodeqing/omnikernel-agent/actions/workflows/release-desktop.yml). Match the commit to the [Windows and Ubuntu CI run](https://github.com/daodeqing/omnikernel-agent/actions/workflows/ci.yml). Each download includes a checksum manifest.

---

## Local Build & Verification (Node.js >= 24)

```bash
npm ci && npm --prefix web ci
npm run typecheck
npm run build
# Desktop sidecars require stable Rust. Set CHROME_PATH to a Chromium executable.
# For /browser, OMNIKERNEL_CHROME_PATH selects a sandbox-capable installation.
# On Ubuntu, use the system Chrome when the Playwright build cannot start.
# export OMNIKERNEL_CHROME_PATH=/opt/google/chrome/chrome
npm run prepare:sidecar
node scripts/verify-sidecars.mjs
node scripts/verify-settings-upgrade.mjs
node scripts/verify-phase1.mjs
node scripts/verify-phase2.mjs
node scripts/verify-phase3.mjs
node scripts/verify-wave1.mjs
node scripts/verify-wave2.mjs
node scripts/verify-wave3.mjs
node scripts/verify-wave4.mjs
node scripts/verify-wave5.mjs
node scripts/verify-wave6.mjs
node scripts/verify-wave7.mjs
node scripts/verify-wave8.mjs
node scripts/verify-wave9.mjs
node scripts/verify-wave10.mjs
node scripts/verify-wave11.mjs
node scripts/verify-wave12.mjs
# Windows only, with an interactive desktop
node scripts/verify-desktop-window.mjs
npm run verify:ui
```

---

## Launching in Antigravity Cloud

1. Open this repository (`daodeqing/omnikernel-agent`) in **Antigravity Cloud**.
2. Copy the Phase 1 launch prompt from [`docs/CLOUD_PROMPT.md`](./docs/CLOUD_PROMPT.md) and send it.
3. The Cloud Agent will automatically read `AGENTS.md`, `docs/ARCHITECTURE_SPECS.md`, and `docs/TASKS.md`, implement Phase 1 end-to-end, run the full automated verification suite (`verify-phase1.mjs`), and push green CI commits.
4. Run `gh workflow run release-desktop.yml --ref <branch>` for desktop packages. Each platform artifact includes a SHA-256 manifest. A branch build does not publish a tag.

---

## License

MIT License — see [`LICENSE`](./LICENSE).
