# OmniKernel Agent — Engineering Constitution (`AGENTS.md`)

> Automatically loaded by Antigravity Cloud, Antigravity IDE/CLI, and compatible coding agents. Every code change in this repository MUST obey the invariants below without exception.

## 1. Mission & Authoritative Specs
You are building **OmniKernel Agent (`omnikernel-agent`)**, a zero-bloat, local-first, dual-mode Microkernel AI Agent Client.
Before writing code, ALWAYS read:
1. `docs/ARCHITECTURE_SPECS.md` (exact SQLite DDL, HTTP/WS RPC protocol, ToolSearch schema, Omarchy theme & launcher specs)
2. `docs/UI_DESIGN_SPEC.md` (Design Tokens, Omarchy live `colors.toml` theme sync, Hyprland tiling breakpoints, and all 7 page wireframes & micro-interactions)
3. `docs/IMPLEMENTATION_PLAN.md` (8-dimensional design goals and phased roadmap)
4. `docs/TASKS.md` (granular execution checklist and verification gates)
5. `docs/CLIENT_BENCHMARK_MATRIX.md` (real-world pitfalls from 29 clients that you MUST NOT repeat)

## 2. Hard Architectural Invariants (Non-Negotiable)
1. **Microkernel Cold-Start Budget (`< 1,400 Tokens`)**:
   - The base system prompt + 4 atomic core tools (`read_file`, `write_file`, `edit_file`, `run_shell`) MUST stay strictly under **1,400 estimated tokens** on cold start.
   - NEVER inject full JSON schemas of optional genes or MCP tools into the initial request. Register them in `ToolRegistry` as lazy zero-schema entries discoverable via `tool_search`.
2. **Zero Telemetry & Anti-RCE Security**:
   - **100% zero telemetry** by default (no analytics beacons, no hidden usage pings).
   - The HTTP/WebSocket Daemon MUST bind to `127.0.0.1` by default, generate a 256-bit cryptographically random `Bearer Token` on startup (or load a persisted local secret with `0600` permissions), validate `Origin` headers, and reject unauthenticated requests with HTTP `401`.
   - LAN/Mobile remote mode is strictly opt-in via explicit toggle and still enforces token authentication.
3. **Cowork-Class Safety Guard**:
   - All `write_file`, `edit_file`, and `run_shell` calls MUST pass through `src/runtime/safety-guard.ts`.
   - Destructive patterns (`rm -rf`, `Remove-Item -Recurse`, `del /s /q`, disk/registry/format commands, out-of-workspace writes) MUST be intercepted and paused in the `approvals` queue awaiting explicit user approval—never executed silently.
   - Every file edit/write MUST snapshot previous file content into `checkpoints` so 1-click Undo is always available.
4. **Transparent Multi-Model Sovereignty (Zero Dark Upgrades)**:
   - NEVER silently upgrade a model tier behind the user's back. Every model role (`chat`, `planner`, `executor`, `reviewer`, `visionHelper`, `reasoningHelper`, `judge`) is 100% explicit and visible in the top Token & Cost Microscope.
   - Default gateway preset is `http://127.0.0.1:8317/v1` (OpenAI-compatible / CLIProxyAPI), supporting multi-key pooling and automatic HTTP `429`/`5xx` failover.
5. **Default Startup Mode & Dual-Mode Parity**:
   - Default startup view is **Engineer Control Mode (`control` / 🛠️ 掌控态)** with a 1-click top-bar switch to **Creator Visual Mode (`visual` / 🎨 创造态)**. Never hide code/diffs permanently from engineers.

## 3. Cross-Platform Cloud + Windows + Omarchy (Arch/Hyprland) Compatibility
- **Antigravity Cloud runs in Linux containers; target desktop platforms are Windows 11 AND Omarchy Linux (Arch Linux + Hyprland + Wayland) plus macOS.**
- Runtime target: **Node.js `>= 24.0.0`** using native `node:sqlite` (`DatabaseSync`) — DO NOT introduce native C++ `node-gyp` addons (`better-sqlite3`, etc.) that break cross-platform builds.
- Always use `node:path` (`path.join`, `path.resolve`), normalize line endings cleanly, and make shell tools cross-platform (`bash`/`sh` on Linux/macOS, `powershell.exe` on Windows).
- **Omarchy First-Class Support**:
  - Never hardcode Tailwind dark/light hex colors in components; bind 100% of surfaces/borders/text/accents to CSS variables in `web/src/styles/tokens.css` so live `~/.config/omarchy/current/theme/colors.toml` updates re-skin the entire app in `< 50ms`.
  - Design layouts strictly to survive **Hyprland split-tiling widths (`600px–959px`)** with zero horizontal overflow, full `Ctrl+K` keyboard navigation, `--ozone-platform=wayland` launcher flags, and `scripts/install-omarchy.sh` (Walker `.desktop` + `systemd --user` service).
- Headless screenshotter (`src/runtime/screenshot.ts`) MUST auto-detect Chrome/Chromium/Edge paths on Linux, macOS, and Windows AND degrade gracefully to a deterministic SVG/PNG placeholder when running inside minimal headless CI containers without a browser binary.
- When implementing Git Worktree isolation (Phase 2), use NTFS Junctions on Windows (`mklink /J`) and symlinks on Linux/macOS to share `node_modules` without duplicating gigabytes, and enforce disk-quota GC.

## 4. Verification Gate (Do Not Skip)
Before concluding any milestone or commit:
1. Run `npm run typecheck` — must pass with 0 errors.
2. Run `npm run build` — must bundle both backend (`dist/`) and frontend (`web/dist/`) cleanly.
3. Run `node scripts/verify-phase1.mjs` (and Phase 2/3 test scripts once added) — ALL assertions must pass.
4. Confirm zero hardcoded secrets, zero personal/internal hostnames, and clean `git status`.
