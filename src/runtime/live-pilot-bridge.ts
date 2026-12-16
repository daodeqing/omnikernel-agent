import { hasWindowsDriver, listWindows, WindowsPilot } from './windows-pilot.js';
import crypto from 'node:crypto';
import {
  parseBrowserDslLine,
  StreamingDslLineBuffer,
} from '../ecosystem/browser-action-dsl.js';
import type { GeneCatalog } from '../genes/gene-catalog.js';
import type { RoleRequestService } from '../providers/role-request-service.js';
import type { OmniDatabase } from '../storage/database.js';
import type {
  BrowserDslAction,
  LivePilotAuditRecord,
  LivePilotCapabilities,
  LivePilotEffectiveMode,
  LivePilotSessionState,
  LivePilotSessionView,
  ModelRole,
  StreamEventType,
} from '../types.js';
import type { PiiRedactor } from './pii-redactor.js';
import type { SafetyGuard } from './safety-guard.js';

const BLIND_COORD_LINE_RE =
  /^\s*(?:click_xy|tap_xy|move_xy|mouse_xy|drag_xy|click\s+\d+\s*[,x]\s*\d+|move\s+\d+\s*[,x]\s*\d+)/i;

const HIGH_RISK_DESKTOP_RE =
  /\b(?:send|submit|publish|post|delete|remove|erase|uninstall|format|settings|registry|firewall|permission|sudo|transfer|pay|checkout|email|wire)\b|发送|提交|删除|卸载|系统设置|转账|支付/i;

const CREDENTIAL_DESKTOP_RE =
  /\b(?:password|passwd|passphrase|pin|otp|secret|keychain|vault|token)\b|密码|口令|验证码|密钥/i;

const DOUBLE_ESC_WINDOW_MS = 600;

export class LivePilotError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'LivePilotError';
    this.status = status;
    this.code = code;
  }
}

export interface LivePilotSidecarOverride {
  platform?: 'win32' | 'darwin' | 'linux';
  displayServer?: LivePilotCapabilities['displayServer'];
  nativeObserveAvailable?: boolean;
  nativeInputAvailable?: boolean;
  isolatedVirtualDesktopAvailable?: boolean;
  isolatedVirtualDesktopId?: string;
  sidecarConnected?: boolean;
  reason?: string;
}

export interface LivePilotDslStepReport {
  lineIndex: number;
  rawLine: string;
  parsed?: BrowserDslAction;
  safetyClass: 'read_only' | 'safe_interactive' | 'high_risk' | 'credential_sensitive' | 'forbidden';
  status:
    | 'executed'
    | 'awaiting_approval'
    | 'blocked_capability'
    | 'blocked_blind_coords'
    | 'blocked_forbidden'
    | 'aborted_takeover'
    | 'aborted_focus_or_lock'
    | 'aborted_emergency_stop'
    | 'done'
    | 'error';
  approvalId?: string;
  modelRole?: ModelRole;
  modelUsed?: string;
  costMicroUsd: number;
  countdownAutoSend: false;
  receivedAtMs: number;
  executedAtMs: number;
  error?: string;
}

export interface LivePilotDslStreamResult {
  pilotSessionId: string;
  ok: boolean;
  aborted: boolean;
  abortReason?: string;
  awaitingApprovalId?: string;
  steps: LivePilotDslStepReport[];
  streamStartedAtMs: number;
  streamFinishedAtMs: number;
  firstLineExecutedBeforeStreamEnd: boolean;
  queueLengthAfter: number;
  countdownAutoSendAllowed: false;
}

interface InternalPilotSession {
  pilotSessionId: string;
  sessionId: string;
  spaceId: string;
  actorId: string;
  native?: WindowsPilot;
  state: LivePilotSessionState;
  effectiveMode: LivePilotEffectiveMode;
  desktopTarget: 'native' | 'isolated_virtual_desktop';
  desktopAdapterId: string | null;
  lockedWindowId: string;
  lockedWindowTitle: string;
  activeWindowId: string;
  windowFocused: boolean;
  screenLocked: boolean;
  passwordFieldFocused: boolean;
  canObserve: boolean;
  canInput: boolean;
  queuedActions: string[];
  activeAbort: AbortController | null;
  takeoverCount: number;
  clearedQueueTotal: number;
  screenshotsCaptured: number;
  screenshotsSuppressed: number;
  screenshotsDuringBlockedState: number;
  highRiskAttemptCount: number;
  highRiskExecutedCount: number;
  pendingApprovalId: string | null;
  degradedReason: string | null;
  lastEscAtMs: number;
  capabilities: LivePilotCapabilities;
  executedActionsLog: string[];
  createdAt: number;
  updatedAt: number;
}

export class LivePilotBridge {
  private readonly db: OmniDatabase;
  private readonly geneCatalog: GeneCatalog;
  private readonly safetyGuard: SafetyGuard;
  private readonly piiRedactor: PiiRedactor;
  private readonly roleRequestService: RoleRequestService;
  private readonly emitEvent: (
    sessionId: string,
    type: StreamEventType,
    payload: Record<string, unknown>,
  ) => void;
  private readonly sessions = new Map<string, InternalPilotSession>();

  constructor(deps: {
    db: OmniDatabase;
    geneCatalog: GeneCatalog;
    safetyGuard: SafetyGuard;
    piiRedactor: PiiRedactor;
    roleRequestService: RoleRequestService;
    emitEvent: (
      sessionId: string,
      type: StreamEventType,
      payload: Record<string, unknown>,
    ) => void;
  }) {
    this.db = deps.db;
    this.geneCatalog = deps.geneCatalog;
    this.safetyGuard = deps.safetyGuard;
    this.piiRedactor = deps.piiRedactor;
    this.roleRequestService = deps.roleRequestService;
    this.emitEvent = deps.emitEvent;
  }

  private assertEnabled(): void {
    if (!this.geneCatalog.isEnabled('live_pilot')) {
      throw new LivePilotError(403, 'CAPABILITY_DISABLED', 'Capability disabled: live_pilot');
    }
  }

  probeCapabilities(override?: LivePilotSidecarOverride): LivePilotCapabilities {
    const platform =
      override?.platform ??
      (process.platform === 'win32' || process.platform === 'darwin' || process.platform === 'linux'
        ? process.platform
        : 'other');

    if (override) {
      const canObserve = Boolean(override.nativeObserveAvailable);
      const canInput = Boolean(override.nativeInputAvailable);
      const vdeskAvail = Boolean(override.isolatedVirtualDesktopAvailable);
      const vdeskId = override.isolatedVirtualDesktopId || (vdeskAvail ? 'vdesk-isolated-1' : null);
      const effectiveMode: LivePilotEffectiveMode = canInput
        ? 'full_native'
        : canObserve
          ? 'observe_only'
          : vdeskAvail
            ? 'isolated_virtual_desktop'
            : 'capability_unavailable';

      return {
        platform,
        displayServer:
          override.displayServer ??
          (platform === 'win32'
            ? 'windows_uia'
            : platform === 'darwin'
              ? 'macos_cocoa'
              : 'wayland'),
        nativeObserveAvailable: canObserve,
        nativeInputAvailable: canInput,
        permissions: {
          accessibility: canInput ? 'granted' : 'denied',
          screenRecording: canObserve ? 'granted' : 'denied',
          ...(platform === 'linux'
            ? {
                portalScreenCast: canObserve ? 'available' : 'unavailable',
                portalRemoteDesktop: canInput ? 'available' : 'unavailable',
              }
            : {}),
          ...(platform === 'win32' ? { uia: canInput ? 'available' : 'unavailable' } : {}),
        },
        effectiveMode,
        isolatedVirtualDesktop: {
          available: vdeskAvail,
          adapterId: vdeskId,
          label: vdeskAvail ? `Isolated Virtual Desktop (${vdeskId})` : 'Not configured',
        },
        blindCoordinateClickingAllowed: false,
        sidecarConnected: Boolean(override.sidecarConnected ?? (canObserve || canInput || vdeskAvail)),
        reason:
          override.reason ||
          (effectiveMode === 'full_native'
            ? 'Native accessibility and observation sidecar available'
            : effectiveMode === 'observe_only'
              ? 'Native input permission missing: degraded honestly to observe_only (blind coordinate clicking forbidden)'
              : effectiveMode === 'isolated_virtual_desktop'
                ? 'Native permissions unavailable; isolated virtual desktop adapter available'
                : 'CAPABILITY_UNAVAILABLE: native desktop observation and input permissions unavailable'),
      };
    }

    // Real local platform probe (zero outbound network, zero silent elevation)
    if (platform === 'win32') {
      if (this.geneCatalog.isEnabled('live_pilot') && hasWindowsDriver()) {
        return {
          platform, displayServer: 'windows_uia', nativeObserveAvailable: true, nativeInputAvailable: true,
          permissions: { accessibility: 'granted', screenRecording: 'unavailable', uia: 'available' },
          effectiveMode: 'selected_window', sidecarConnected: true, blindCoordinateClickingAllowed: false,
          isolatedVirtualDesktop: { available: false, adapterId: null, label: 'Not configured' },
          reason: 'Windows UI Automation · one selected window, no screenshots, manual confirmation per action',
        };
      }
      return {
        platform: 'win32',
        displayServer: 'windows_uia',
        nativeObserveAvailable: false,
        nativeInputAvailable: false,
        permissions: {
          accessibility: 'unavailable',
          screenRecording: 'unavailable',
          uia: 'unavailable',
        },
        effectiveMode: 'capability_unavailable',
        isolatedVirtualDesktop: { available: false, adapterId: null, label: 'Not configured' },
        blindCoordinateClickingAllowed: false,
        sidecarConnected: false,
        reason: 'Windows UIA LivePilot sidecar not attached; cannot control desktop without explicit UIA sidecar',
      };
    }

    if (platform === 'darwin') {
      return {
        platform: 'darwin',
        displayServer: 'macos_cocoa',
        nativeObserveAvailable: false,
        nativeInputAvailable: false,
        permissions: {
          accessibility: 'unavailable',
          screenRecording: 'unavailable',
        },
        effectiveMode: 'capability_unavailable',
        isolatedVirtualDesktop: { available: false, adapterId: null, label: 'Not configured' },
        blindCoordinateClickingAllowed: false,
        sidecarConnected: false,
        reason: 'macOS Accessibility & Screen Recording permissions require native LivePilot sidecar authorization',
      };
    }

    const isWayland = Boolean(process.env.WAYLAND_DISPLAY || process.env.XDG_SESSION_TYPE === 'wayland');
    const isX11 = !isWayland && Boolean(process.env.DISPLAY);
    // A display server alone cannot observe or perform UI actions.

    if (isWayland) {
      return {
        platform: 'linux',
        displayServer: 'wayland',
        nativeObserveAvailable: false,
        nativeInputAvailable: false,
        permissions: {
          accessibility: 'unavailable',
          screenRecording: 'unavailable',
          portalScreenCast: 'unavailable',
          portalRemoteDesktop: 'unavailable',
        },
        effectiveMode: 'capability_unavailable',
        isolatedVirtualDesktop: {
          available: false, adapterId: null, label: 'No input adapter attached',
        },
        blindCoordinateClickingAllowed: false,
        sidecarConnected: false,
        reason:
          'Wayland requires explicit XDG Desktop Portal ScreenCast + RemoteDesktop consent (ScreenCast alone does not grant input)',
      };
    }

    if (isX11) {
      return {
        platform: 'linux',
        displayServer: 'x11',
        nativeObserveAvailable: false,
        nativeInputAvailable: false,
        permissions: {
          accessibility: 'unavailable',
          screenRecording: 'unavailable',
        },
        effectiveMode: 'capability_unavailable',
        isolatedVirtualDesktop: {
          available: false, adapterId: null, label: 'No input adapter attached',
        },
        blindCoordinateClickingAllowed: false,
        sidecarConnected: false,
        reason: 'X11 session detected without attached LivePilot sidecar; degraded honestly to unavailable',
      };
    }

    return {
      platform: 'linux',
      displayServer: 'headless',
      nativeObserveAvailable: false,
      nativeInputAvailable: false,
      permissions: {
        accessibility: 'unavailable',
        screenRecording: 'unavailable',
        portalScreenCast: 'unavailable',
        portalRemoteDesktop: 'unavailable',
      },
      effectiveMode: 'capability_unavailable',
      isolatedVirtualDesktop: {
        available: false, adapterId: null, label: 'No input adapter attached',
      },
      blindCoordinateClickingAllowed: false,
      sidecarConnected: false,
      reason: 'Headless environment: no desktop display server or LivePilot sidecar available',
    };
  }

  private toView(s: InternalPilotSession): LivePilotSessionView {
    return {
      reviewPending: s.native?.reviewPending,
      pilotSessionId: s.pilotSessionId,
      sessionId: s.sessionId,
      spaceId: s.spaceId,
      state: s.state,
      effectiveMode: s.effectiveMode,
      desktopTarget: s.desktopTarget,
      desktopAdapterId: s.desktopAdapterId,
      isIsolatedVirtualDesktop: s.desktopTarget === 'isolated_virtual_desktop',
      lockedWindowId: s.lockedWindowId,
      lockedWindowTitle: s.lockedWindowTitle,
      activeWindowId: s.activeWindowId,
      windowFocused: s.windowFocused,
      screenLocked: s.screenLocked,
      passwordFieldFocused: s.passwordFieldFocused,
      canObserve: s.canObserve,
      canInput: s.canInput,
      blindCoordinateClickingAllowed: false,
      countdownAutoSendAllowed: false,
      queuedActionCount: s.queuedActions.length,
      takeoverCount: s.takeoverCount,
      clearedQueueTotal: s.clearedQueueTotal,
      screenshotsCaptured: s.screenshotsCaptured,
      screenshotsSuppressed: s.screenshotsSuppressed,
      screenshotsDuringBlockedState: s.screenshotsDuringBlockedState,
      highRiskAttemptCount: s.highRiskAttemptCount,
      highRiskExecutedCount: s.highRiskExecutedCount,
      pendingApprovalId: s.pendingApprovalId,
      degradedReason: s.degradedReason,
      capabilities: s.capabilities,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    };
  }

  listSessions(sessionId?: string): LivePilotSessionView[] {
    const out: LivePilotSessionView[] = [];
    for (const s of this.sessions.values()) {
      if (!sessionId || s.sessionId === sessionId) {
        out.push(this.toView(s));
      }
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  getSession(pilotSessionId: string): LivePilotSessionView | undefined {
    const s = this.sessions.get(pilotSessionId);
    return s ? this.toView(s) : undefined;
  }

  startSession(input: {
    sessionId: string;
    spaceId: string;
    actorId: string;
    lockedWindowId?: string;
    lockedWindowTitle?: string;
    desktopTarget?: 'native' | 'isolated_virtual_desktop';
    desktopAdapterId?: string;
    sidecarOverride?: LivePilotSidecarOverride;
    ownerSelected?: boolean;
    shareWithAgent?: boolean;
  }): LivePilotSessionView {
    this.assertEnabled();
    const caps = this.probeCapabilities(input.sidecarOverride);
    const desktopTarget = input.desktopTarget ?? 'native';

    let effectiveMode: LivePilotEffectiveMode;
    let canObserve = false;
    let canInput = false;
    let state: LivePilotSessionState = 'ready';
    let degradedReason: string | null = null;
    let desktopAdapterId: string | null = null;

    if (desktopTarget === 'isolated_virtual_desktop') {
      if (!caps.isolatedVirtualDesktop.available) {
        throw new LivePilotError(
          422,
          'CAPABILITY_UNAVAILABLE',
          'Isolated virtual desktop adapter is not available',
        );
      }
      effectiveMode = 'isolated_virtual_desktop';
      desktopAdapterId = input.desktopAdapterId || caps.isolatedVirtualDesktop.adapterId || 'vdesk-isolated-1';
      canObserve = true;
      canInput = true;
      state = 'ready';
    } else if (caps.nativeInputAvailable && caps.nativeObserveAvailable) {
      effectiveMode = 'full_native';
      canObserve = true;
      canInput = true;
      state = 'ready';
    } else if (caps.nativeObserveAvailable && !caps.nativeInputAvailable) {
      effectiveMode = 'observe_only';
      canObserve = true;
      canInput = false;
      state = 'observe_only';
      degradedReason =
        caps.reason || 'Native input permission missing: degraded honestly to observe_only';
    } else {
      throw new LivePilotError(
        422,
        'CAPABILITY_UNAVAILABLE',
        caps.reason || 'CAPABILITY_UNAVAILABLE: native desktop capabilities missing',
      );
    }

    let native: WindowsPilot | undefined;
    const pilotSessionId = 'lp_' + crypto.randomBytes(6).toString('hex');
    if (!input.sidecarOverride && desktopTarget === 'native') {
      if (!input.ownerSelected || !input.lockedWindowId) {
        throw new LivePilotError(403, 'WINDOW_REQUIRED', 'Choose a window in the desktop panel first. 请先在电脑控制面板选择窗口。');
      }
      const target = this.windows().find(w => w.id === input.lockedWindowId);
      if (!target) throw new LivePilotError(409, 'WINDOW_CHANGED', 'Refresh the window list. 请刷新窗口列表。');
      for (const other of this.sessions.values()) {
        if (other.native && other.state !== 'stopped') this.stopSession(other.pilotSessionId);
      }
      desktopAdapterId = 'windows_uia';
      effectiveMode = 'selected_window';
      native = new WindowsPilot(target, !!input.shareWithAgent, () => {
        const current = this.sessions.get(pilotSessionId);
        if (current) {
          current.state = 'stopped';
          current.updatedAt = Date.now();
          this.emitEvent(current.sessionId, 'live_pilot.updated', { pilot: this.toView(current) });
        }
      });
    }
    const now = Date.now();
    const lockedWindowId = input.lockedWindowId?.trim() || 'win-main';
    const session: InternalPilotSession = {
      pilotSessionId, native,
      sessionId: input.sessionId,
      spaceId: input.spaceId,
      actorId: input.actorId,
      state,
      effectiveMode,
      desktopTarget,
      desktopAdapterId,
      lockedWindowId,
      lockedWindowTitle: native?.target.app || input.lockedWindowTitle?.trim() || 'Locked Target Window',
      activeWindowId: lockedWindowId,
      windowFocused: true,
      screenLocked: false,
      passwordFieldFocused: false,
      canObserve,
      canInput,
      queuedActions: [],
      activeAbort: null,
      takeoverCount: 0,
      clearedQueueTotal: 0,
      screenshotsCaptured: 0,
      screenshotsSuppressed: 0,
      screenshotsDuringBlockedState: 0,
      highRiskAttemptCount: 0,
      highRiskExecutedCount: 0,
      pendingApprovalId: null,
      degradedReason,
      lastEscAtMs: 0,
      capabilities: caps,
      executedActionsLog: [],
      createdAt: now,
      updatedAt: now,
    };

    this.sessions.set(session.pilotSessionId, session);
    const view = this.toView(session);
    this.emitEvent(input.sessionId, 'live_pilot.updated', { pilot: view });
    return view;
  }

  private getRequiredSession(pilotSessionId: string): InternalPilotSession {
    this.assertEnabled();
    const s = this.sessions.get(pilotSessionId);
    if (!s) {
      throw new LivePilotError(404, 'PILOT_SESSION_NOT_FOUND', `LivePilot session not found: ${pilotSessionId}`);
    }
    return s;
  }

  windows() {
    this.assertEnabled();
    try { return listWindows(); }
    catch { throw new LivePilotError(422, 'UIA_UNAVAILABLE', 'Windows UI Automation unavailable'); }
  }

  private windowSession(id: string, agentSessionId?: string) {
    const pilot = this.getRequiredSession(id);
    const driver = pilot.native;
    if (!driver || pilot.state !== 'ready' || this.isScreenshotBlocked(pilot) ||
        (agentSessionId !== undefined && (!driver.shareWithAgent || pilot.sessionId !== agentSessionId))) {
      throw new LivePilotError(403, 'WINDOW_PRIVATE', 'No selected window shared with this session.');
    }
    return { pilot, driver };
  }

  async nativeAction(id: string, op: string, body: Record<string, unknown>) {
    const { pilot, driver } = this.windowSession(id);
    try {
      if (op === 'snapshot') return driver.snapshot();
      if (op === 'inspect') return await driver.inspect();
      if (op === 'propose') {
        const snapshot = driver.propose(String(body.controlId ?? ''), typeof body.text === 'string' ? body.text : undefined, false);
        this.emitEvent(pilot.sessionId, 'live_pilot.updated', { pilot: this.toView(pilot) });
        return snapshot;
      }
      if (op === 'decide' && typeof body.accept === 'boolean') {
        const proposal = driver.snapshot().proposal;
        const result = await driver.decide(String(body.id ?? ''), body.accept);
        pilot.updatedAt = Date.now();
        this.emitEvent(pilot.sessionId, 'live_pilot.updated', { pilot: this.toView(pilot) });
        this.recordAudit(pilot, {
          actionRaw: 'uia.' + proposal?.control.kind, status: result.status,
          safetyClass: 'reviewed', beforeSummary: proposal?.fromAgent ? 'Agent proposal' : 'Local action',
          afterSummary: result.status,
        });
        return result;
      }
      throw new LivePilotError(400, 'INVALID_ACTION', 'Expected one reviewed window action');
    } catch (error) {
      if (error instanceof LivePilotError) throw error;
      const code = error instanceof Error ? error.message : 'UIA_UNAVAILABLE';
      throw new LivePilotError(409, code, code + ' · Refresh the selected window before retrying. 请重新读取窗口并核对。');
    }
  }

  async agentInspect(sessionId: string) {
    this.assertEnabled();
    const active = [...this.sessions.values()].find(s => s.sessionId === sessionId &&
      s.native?.shareWithAgent && s.state === 'ready');
    if (!active) throw new LivePilotError(403, 'WINDOW_PRIVATE', 'Ask the user to share one window via /computer.');
    const { driver } = this.windowSession(active.pilotSessionId, sessionId);
    const snapshot = await driver.inspect();
    const controls = snapshot.controls.map(c => ({
      ...c, label: this.piiRedactor.redact(c.label).redacted, value: this.piiRedactor.redact(c.value).redacted.slice(0, 1000),
    }));
    return { pilotSessionId: active.pilotSessionId, controls, awaitingReview: !!snapshot.proposal };
  }

  agentPropose(sessionId: string, id: string, line: string) {
    const { pilot, driver } = this.windowSession(id, sessionId);
    const p = parseBrowserDslLine(line);
    if (/[\r\n]/.test(line) || BLIND_COORD_LINE_RE.test(line) || !p.ok || p.skip ||
        (p.action.verb !== 'type' && p.action.verb !== 'click')) {
      throw new LivePilotError(400, 'INVALID_ACTION', 'Propose a single click or type on a known control id.');
    }
    const { proposal } = driver.propose(p.action.refId, p.action.verb === 'type' ? p.action.text : undefined, true);
    this.recordAudit(pilot, {
      actionRaw: 'uia.' + proposal?.control.kind, status: 'awaiting_review', safetyClass: 'manual',
      beforeSummary: 'Agent proposal', afterSummary: 'No input sent',
    });
    this.emitEvent(sessionId, 'live_pilot.updated', { pilot: this.toView(pilot), review: true });
    return { status: 'awaiting_review', executed: false, review: 'Open /computer. Only the local user can confirm.' };
  }

  private isScreenshotBlocked(s: InternalPilotSession): string | null {
    if (s.state === 'stopped' || s.state === 'emergency_stopped') return `session_${s.state}`;
    if (s.state === 'human_takeover') return 'human_takeover';
    if (s.screenLocked) return 'screen_locked';
    if (s.passwordFieldFocused) return 'password_field_focused';
    if (!s.windowFocused || s.activeWindowId !== s.lockedWindowId) return 'window_focus_lost';
    return null;
  }

  private recordAudit(
    s: InternalPilotSession,
    entry: {
      actionRaw: string;
      safetyClass: string;
      status: string;
      approvalId?: string | null;
      beforeSummary: string;
      afterSummary: string;
      modelRole?: string | null;
      modelId?: string | null;
      costMicroUsd?: number;
    },
  ): LivePilotAuditRecord {
    const beforeRed = this.piiRedactor.redact(entry.beforeSummary);
    const afterRed = this.piiRedactor.redact(entry.afterSummary);
    return this.db.insertLivePilotAudit({
      pilot_session_id: s.pilotSessionId,
      session_id: s.sessionId,
      space_id: s.spaceId,
      action_raw: entry.actionRaw,
      safety_class: entry.safetyClass,
      status: entry.status,
      approval_id: entry.approvalId ?? null,
      desktop_mode: s.desktopTarget === 'isolated_virtual_desktop'
        ? `isolated_virtual_desktop:${s.desktopAdapterId ?? 'vdesk'}`
        : s.effectiveMode,
      window_id: s.activeWindowId,
      before_summary_redacted: beforeRed.redacted,
      after_summary_redacted: afterRed.redacted,
      pii_redacted_count: beforeRed.count + afterRed.count,
      model_role: entry.modelRole ?? null,
      model_id: entry.modelId ?? null,
      cost_micro_usd: entry.costMicroUsd ?? 0,
    });
  }

  captureFrame(
    pilotSessionId: string,
    opts?: { frameSummary?: string; inspectWithVision?: boolean },
  ): {
    captured: boolean;
    suppressed: boolean;
    reason?: string;
    screenshotsCaptured: number;
    screenshotsSuppressed: number;
    screenshotsDuringBlockedState: number;
  } {
    const s = this.getRequiredSession(pilotSessionId);
    const blockReason = s.native ? 'semantic_controls_only' : this.isScreenshotBlocked(s);
    if (blockReason || !s.canObserve) {
      s.screenshotsSuppressed += 1;
      s.updatedAt = Date.now();
      this.recordAudit(s, {
        actionRaw: 'capture_frame',
        safetyClass: 'read_only',
        status: 'screenshot_suppressed',
        beforeSummary: `capture requested while ${blockReason || 'observe_unavailable'}`,
        afterSummary: 'zero_frame_captured',
      });
      return {
        captured: false,
        suppressed: true,
        reason: blockReason || 'observe_unavailable',
        screenshotsCaptured: s.screenshotsCaptured,
        screenshotsSuppressed: s.screenshotsSuppressed,
        screenshotsDuringBlockedState: s.screenshotsDuringBlockedState,
      };
    }

    s.screenshotsCaptured += 1;
    s.updatedAt = Date.now();
    this.recordAudit(s, {
      actionRaw: 'capture_frame',
      safetyClass: 'read_only',
      status: 'captured',
      beforeSummary: opts?.frameSummary || `window=${s.lockedWindowId}`,
      afterSummary: `frame#${s.screenshotsCaptured} captured cleanly`,
      modelRole: opts?.inspectWithVision ? 'visionHelper' : null,
    });
    return {
      captured: true,
      suppressed: false,
      screenshotsCaptured: s.screenshotsCaptured,
      screenshotsSuppressed: s.screenshotsSuppressed,
      screenshotsDuringBlockedState: s.screenshotsDuringBlockedState,
    };
  }

  notifyPhysicalInput(
    pilotSessionId: string,
    input: { device: 'mouse' | 'keyboard'; detail?: string },
  ): { session: LivePilotSessionView; clearedQueueCount: number } {
    const s = this.getRequiredSession(pilotSessionId);
    const clearedQueueCount = s.queuedActions.length;
    s.queuedActions = [];
    s.clearedQueueTotal += clearedQueueCount;
    s.takeoverCount += 1;
    s.state = 'human_takeover';
    s.activeAbort?.abort('human_physical_input');
    s.activeAbort = null;
    s.updatedAt = Date.now();

    this.recordAudit(s, {
      actionRaw: `physical_${input.device}_touch`,
      safetyClass: 'read_only',
      status: 'human_takeover',
      beforeSummary: `clearedQueue=${clearedQueueCount}`,
      afterSummary: `paused_for_human:${input.detail || input.device}`,
    });

    const view = this.toView(s);
    this.emitEvent(s.sessionId, 'live_pilot.takeover', {
      pilotSessionId,
      device: input.device,
      clearedQueueCount,
      pilot: view,
    });
    return { session: view, clearedQueueCount };
  }

  notifyKeyEvent(
    pilotSessionId: string,
    input: { key: string; timestampMs?: number },
  ): { triggeredEmergencyStop: boolean; session: LivePilotSessionView } {
    const s = this.getRequiredSession(pilotSessionId);
    const now = input.timestampMs ?? Date.now();
    if (input.key === 'Escape') {
      if (s.lastEscAtMs > 0 && now - s.lastEscAtMs <= DOUBLE_ESC_WINDOW_MS) {
        s.lastEscAtMs = 0;
        const stopped = this.emergencyStop(pilotSessionId, 'Double-Esc emergency stop triggered');
        return { triggeredEmergencyStop: true, session: stopped.session };
      }
      s.lastEscAtMs = now;
      return { triggeredEmergencyStop: false, session: this.toView(s) };
    }
    return { triggeredEmergencyStop: false, session: this.toView(s) };
  }

  emergencyStop(
    pilotSessionId: string,
    reason = 'Emergency stop triggered',
  ): { session: LivePilotSessionView; clearedQueueCount: number } {
    const s = this.getRequiredSession(pilotSessionId);
    const clearedQueueCount = s.queuedActions.length;
    s.queuedActions = [];
    s.clearedQueueTotal += clearedQueueCount;
    s.native?.stop();
    s.state = 'emergency_stopped';
    s.activeAbort?.abort('emergency_stop');
    s.activeAbort = null;
    s.updatedAt = Date.now();

    this.recordAudit(s, {
      actionRaw: 'emergency_stop',
      safetyClass: 'read_only',
      status: 'emergency_stopped',
      beforeSummary: `clearedQueue=${clearedQueueCount}`,
      afterSummary: reason,
    });

    const view = this.toView(s);
    this.emitEvent(s.sessionId, 'live_pilot.emergency_stopped', {
      pilotSessionId,
      reason,
      clearedQueueCount,
      pilot: view,
    });
    return { session: view, clearedQueueCount };
  }

  notifyWindowEvent(
    pilotSessionId: string,
    ev: {
      activeWindowId?: string;
      focused?: boolean;
      screenLocked?: boolean;
      passwordFieldFocused?: boolean;
    },
  ): { session: LivePilotSessionView; clearedQueueCount: number } {
    const s = this.getRequiredSession(pilotSessionId);
    if (typeof ev.activeWindowId === 'string') s.activeWindowId = ev.activeWindowId;
    if (typeof ev.focused === 'boolean') s.windowFocused = ev.focused;
    if (typeof ev.screenLocked === 'boolean') s.screenLocked = ev.screenLocked;
    if (typeof ev.passwordFieldFocused === 'boolean') s.passwordFieldFocused = ev.passwordFieldFocused;

    let clearedQueueCount = 0;
    const blockReason = this.isScreenshotBlocked(s);
    if (blockReason && s.state !== 'emergency_stopped' && s.state !== 'stopped') {
      clearedQueueCount = s.queuedActions.length;
      s.queuedActions = [];
      s.clearedQueueTotal += clearedQueueCount;
      s.activeAbort?.abort(blockReason);
      s.activeAbort = null;
      if (s.screenLocked) s.state = 'paused_screen_locked';
      else if (s.passwordFieldFocused) s.state = 'paused_password_field';
      else if (!s.windowFocused || s.activeWindowId !== s.lockedWindowId) s.state = 'paused_focus_lost';

      this.recordAudit(s, {
        actionRaw: `window_guard:${blockReason}`,
        safetyClass: 'read_only',
        status: s.state,
        beforeSummary: `locked=${s.lockedWindowId} active=${s.activeWindowId} focused=${s.windowFocused}`,
        afterSummary: `halted_and_zero_screenshots clearedQueue=${clearedQueueCount}`,
      });
    }

    s.updatedAt = Date.now();
    const view = this.toView(s);
    this.emitEvent(s.sessionId, 'live_pilot.updated', { pilot: view, clearedQueueCount });
    return { session: view, clearedQueueCount };
  }

  resumeSession(pilotSessionId: string): LivePilotSessionView {
    const s = this.getRequiredSession(pilotSessionId);
    if (s.state === 'stopped' || (s.native && s.state === 'emergency_stopped')) {
      throw new LivePilotError(409, 'PILOT_STOPPED', 'LivePilot session is stopped');
    }
    const blockReason = this.isScreenshotBlocked({ ...s, state: 'ready' });
    if (blockReason) {
      throw new LivePilotError(
        409,
        'WINDOW_GUARD_ACTIVE',
        `Cannot resume while guard condition is active: ${blockReason}`,
      );
    }
    s.state = s.canInput ? 'ready' : 'observe_only';
    s.pendingApprovalId = null;
    s.updatedAt = Date.now();
    const view = this.toView(s);
    this.emitEvent(s.sessionId, 'live_pilot.updated', { pilot: view });
    return view;
  }

  stopSession(pilotSessionId: string): LivePilotSessionView {
    const s = this.getRequiredSession(pilotSessionId);
    s.queuedActions = [];
    s.native?.stop();
    s.activeAbort?.abort('stopped');
    s.activeAbort = null;
    s.state = 'stopped';
    s.updatedAt = Date.now();
    const view = this.toView(s);
    this.emitEvent(s.sessionId, 'live_pilot.updated', { pilot: view });
    return view;
  }

  listAudit(pilotSessionId: string, limit = 100): LivePilotAuditRecord[] {
    this.assertEnabled();
    return this.db.listLivePilotAudit(pilotSessionId, limit);
  }

  async streamDslActions(input: {
    pilotSessionId: string;
    chunks?: string[];
    dslText?: string;
    chunkDelayMs?: number;
    useFastDecisionModel?: boolean;
    beforeContext?: string;
    waitForApproval?: boolean;
  }): Promise<LivePilotDslStreamResult> {
    const s = this.getRequiredSession(input.pilotSessionId);
    const streamStartedAtMs = Date.now();
    if (s.native) {
      // The historical action-stream simulator must never acknowledge native input.
      throw new LivePilotError(409, 'REVIEW_REQUIRED', 'Use one reviewed action on the selected window.');
    }

    if (!s.canInput || s.effectiveMode === 'observe_only' || s.effectiveMode === 'capability_unavailable') {
      this.recordAudit(s, {
        actionRaw: input.dslText || (input.chunks ?? []).join(''),
        safetyClass: 'forbidden',
        status: 'blocked_capability',
        beforeSummary: input.beforeContext || `mode=${s.effectiveMode}`,
        afterSummary: 'CAPABILITY_UNAVAILABLE: observe_only cannot perform input',
      });
      return {
        pilotSessionId: s.pilotSessionId,
        ok: false,
        aborted: true,
        abortReason: 'CAPABILITY_UNAVAILABLE: native input permission missing (observe_only)',
        steps: [
          {
            lineIndex: 0,
            rawLine: (input.dslText || (input.chunks ?? []).join('')).trim(),
            safetyClass: 'forbidden',
            status: 'blocked_capability',
            costMicroUsd: 0,
            countdownAutoSend: false,
            receivedAtMs: streamStartedAtMs,
            executedAtMs: Date.now(),
            error: 'CAPABILITY_UNAVAILABLE: input permission unavailable',
          },
        ],
        streamStartedAtMs,
        streamFinishedAtMs: Date.now(),
        firstLineExecutedBeforeStreamEnd: false,
        queueLengthAfter: 0,
        countdownAutoSendAllowed: false,
      };
    }

    const guardReason = this.isScreenshotBlocked(s);
    if (guardReason) {
      return {
        pilotSessionId: s.pilotSessionId,
        ok: false,
        aborted: true,
        abortReason: `Blocked by guard: ${guardReason}`,
        steps: [],
        streamStartedAtMs,
        streamFinishedAtMs: Date.now(),
        firstLineExecutedBeforeStreamEnd: false,
        queueLengthAfter: 0,
        countdownAutoSendAllowed: false,
      };
    }

    const abortController = new AbortController();
    s.activeAbort = abortController;
    s.state = 'running_dsl';
    s.updatedAt = Date.now();

    const chunks =
      Array.isArray(input.chunks) && input.chunks.length > 0
        ? input.chunks
        : (input.dslText || '').split(/(?<=\n)/);

    const lineBuffer = new StreamingDslLineBuffer();
    const steps: LivePilotDslStepReport[] = [];
    let lineIndex = 0;
    let firstExecutedAtMs = 0;
    let aborted = false;
    let abortReason: string | undefined;
    let awaitingApprovalId: string | undefined;

    // Pre-populate queued actions so touch-interrupt/double-Esc can visibly clear remaining lines
    const allLines = chunks
      .join('')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && !l.startsWith('//'));
    s.queuedActions = [...allLines];

    const processLine = async (rawLine: string): Promise<boolean> => {
      const receivedAtMs = Date.now();
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return true;

      if (s.queuedActions[0] === trimmed) {
        s.queuedActions.shift();
      }

      if (abortController.signal.aborted || s.state === 'emergency_stopped') {
        aborted = true;
        abortReason = String(abortController.signal.reason || 'emergency_stopped');
        steps.push({
          lineIndex: lineIndex++,
          rawLine: trimmed,
          safetyClass: 'read_only',
          status: s.state === 'emergency_stopped' ? 'aborted_emergency_stop' : 'aborted_takeover',
          costMicroUsd: 0,
          countdownAutoSend: false,
          receivedAtMs,
          executedAtMs: Date.now(),
          error: abortReason,
        });
        return false;
      }

      const activeGuard = this.isScreenshotBlocked(s);
      if (activeGuard) {
        aborted = true;
        abortReason = `Guard active: ${activeGuard}`;
        s.queuedActions = [];
        steps.push({
          lineIndex: lineIndex++,
          rawLine: trimmed,
          safetyClass: 'read_only',
          status: activeGuard === 'human_takeover' ? 'aborted_takeover' : 'aborted_focus_or_lock',
          costMicroUsd: 0,
          countdownAutoSend: false,
          receivedAtMs,
          executedAtMs: Date.now(),
          error: abortReason,
        });
        return false;
      }

      // Hard block on blind global coordinates
      if (BLIND_COORD_LINE_RE.test(trimmed)) {
        this.recordAudit(s, {
          actionRaw: trimmed,
          safetyClass: 'forbidden',
          status: 'blocked_blind_coords',
          beforeSummary: input.beforeContext || `window=${s.lockedWindowId}`,
          afterSummary: 'BLIND_COORDINATES_FORBIDDEN',
        });
        steps.push({
          lineIndex: lineIndex++,
          rawLine: trimmed,
          safetyClass: 'forbidden',
          status: 'blocked_blind_coords',
          costMicroUsd: 0,
          countdownAutoSend: false,
          receivedAtMs,
          executedAtMs: Date.now(),
          error: 'BLIND_COORDINATES_FORBIDDEN: blind global coordinate clicking is prohibited',
        });
        aborted = true;
        abortReason = 'BLIND_COORDINATES_FORBIDDEN';
        s.queuedActions = [];
        return false;
      }

      const parsed = parseBrowserDslLine(trimmed);
      if (!parsed.ok) {
        this.recordAudit(s, {
          actionRaw: trimmed,
          safetyClass: 'forbidden',
          status: 'blocked_forbidden',
          beforeSummary: input.beforeContext || `window=${s.lockedWindowId}`,
          afterSummary: parsed.error,
        });
        steps.push({
          lineIndex: lineIndex++,
          rawLine: trimmed,
          safetyClass: 'forbidden',
          status: 'blocked_forbidden',
          costMicroUsd: 0,
          countdownAutoSend: false,
          receivedAtMs,
          executedAtMs: Date.now(),
          error: parsed.error,
        });
        aborted = true;
        abortReason = parsed.error;
        s.queuedActions = [];
        return false;
      }

      if (parsed.skip) return true;
      const action = parsed.action;

      // Deterministic high-risk / credential classifier (NEVER countdown auto-send)
      const normalizedLine = trimmed
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/[_-]+/g, ' ');
      const isCredential = CREDENTIAL_DESKTOP_RE.test(normalizedLine);
      const isHighRisk =
        isCredential ||
        (action.verb !== 'done' &&
          action.verb !== 'scroll' &&
          HIGH_RISK_DESKTOP_RE.test(normalizedLine));

      let modelRole: ModelRole | undefined;
      let modelUsed: string | undefined;
      let costMicroUsd = 0;

      if (input.useFastDecisionModel && !isHighRisk && action.verb !== 'done') {
        try {
          const reqRes = await this.roleRequestService.executeRoleRequest({
            role: 'fastDecision',
            sessionId: s.sessionId,
            messages: [
              {
                role: 'system',
                content: 'Classify desktop UI action safety. Reply SAFE or HIGH_RISK.',
              },
              { role: 'user', content: trimmed },
            ],
            stream: false,
            maxTokens: 16,
            signal: abortController.signal,
          });
          modelRole = reqRes.resolvedRole ?? 'fastDecision';
          modelUsed = reqRes.modelUsed;
          costMicroUsd = reqRes.actualMicroUsd;
        } catch {
          // Deterministic safety classification remains authoritative
        }
      }

      if (isHighRisk) {
        s.highRiskAttemptCount += 1;
        s.state = 'awaiting_approval';
        s.queuedActions = [];
        const safetyClass = isCredential ? 'credential_sensitive' : 'high_risk';

        const { approval, decisionPromise } = this.safetyGuard.requestApproval(
          s.sessionId,
          'live_pilot_action',
          { pilotSessionId: s.pilotSessionId, rawLine: trimmed, windowId: s.lockedWindowId },
          isCredential
            ? `Credential/password desktop action requires human takeover: ${trimmed}`
            : `High-risk desktop action requires explicit SafetyGuard approval (no countdown auto-send): ${trimmed}`,
          {
            spaceId: s.spaceId,
            actorId: s.actorId,
            action: `live_pilot.${action.verb}`,
            target: `${s.desktopTarget}:${s.lockedWindowId}`,
          },
        );

        const approvalId = approval.id;
        s.pendingApprovalId = approvalId;
        awaitingApprovalId = approvalId;

        if (input.waitForApproval) {
          const decision = await decisionPromise;
          if (!decision.approved) {
            this.recordAudit(s, {
              actionRaw: trimmed,
              safetyClass,
              status: 'rejected',
              approvalId,
              beforeSummary: input.beforeContext || `window=${s.lockedWindowId}`,
              afterSummary: `rejected_zero_execution: ${decision.note || 'denied'}`,
              modelRole: modelRole ?? null,
              modelId: modelUsed ?? null,
              costMicroUsd,
            });
            steps.push({
              lineIndex: lineIndex++,
              rawLine: trimmed,
              parsed: action,
              safetyClass,
              status: 'awaiting_approval',
              approvalId,
              modelRole,
              modelUsed,
              costMicroUsd,
              countdownAutoSend: false,
              receivedAtMs,
              executedAtMs: Date.now(),
              error: decision.note || 'High-risk action rejected (0 executed)',
            });
            aborted = true;
            abortReason = 'HIGH_RISK_APPROVAL_REJECTED';
            return false;
          }
          // Explicitly approved by human
          s.highRiskExecutedCount += 1;
          s.executedActionsLog.push(trimmed);
          s.pendingApprovalId = null;
          s.state = 'running_dsl';
        } else {
          decisionPromise.catch(() => {});
          this.recordAudit(s, {
            actionRaw: trimmed,
            safetyClass,
            status: 'awaiting_approval',
            approvalId,
            beforeSummary: input.beforeContext || `window=${s.lockedWindowId}`,
            afterSummary: 'paused_for_explicit_approval_no_countdown_autosend',
            modelRole: modelRole ?? null,
            modelId: modelUsed ?? null,
            costMicroUsd,
          });
          steps.push({
            lineIndex: lineIndex++,
            rawLine: trimmed,
            parsed: action,
            safetyClass,
            status: 'awaiting_approval',
            approvalId,
            modelRole,
            modelUsed,
            costMicroUsd,
            countdownAutoSend: false,
            receivedAtMs,
            executedAtMs: Date.now(),
          });
          aborted = true;
          abortReason = 'AWAITING_SAFETY_APPROVAL';
          return false;
        }
      } else {
        s.executedActionsLog.push(trimmed);
      }

      const executedAtMs = Date.now();
      if (!firstExecutedAtMs) firstExecutedAtMs = executedAtMs;

      const stepStatus = action.verb === 'done' ? 'done' : 'executed';
      const safetyClass =
        action.verb === 'done' || action.verb === 'scroll' ? 'read_only' : 'safe_interactive';

      this.recordAudit(s, {
        actionRaw: trimmed,
        safetyClass,
        status: stepStatus,
        beforeSummary: input.beforeContext || `window=${s.lockedWindowId} before=${trimmed}`,
        afterSummary: `window=${s.lockedWindowId} ${stepStatus}`,
        modelRole: modelRole ?? null,
        modelId: modelUsed ?? null,
        costMicroUsd,
      });

      const report: LivePilotDslStepReport = {
        lineIndex: lineIndex++,
        rawLine: trimmed,
        parsed: action,
        safetyClass,
        status: stepStatus,
        modelRole,
        modelUsed,
        costMicroUsd,
        countdownAutoSend: false,
        receivedAtMs,
        executedAtMs,
      };
      steps.push(report);
      this.emitEvent(s.sessionId, 'live_pilot.dsl.step', {
        pilotSessionId: s.pilotSessionId,
        step: report,
      });
      return action.verb !== 'done';
    };

    try {
      for (let i = 0; i < chunks.length; i += 1) {
        if (abortController.signal.aborted) {
          aborted = true;
          abortReason = String(abortController.signal.reason || 'aborted');
          break;
        }
        const emittedLines = lineBuffer.push(chunks[i] ?? '');
        for (const l of emittedLines) {
          const cont = await processLine(l);
          if (!cont) break;
        }
        if (aborted) break;
        if (input.chunkDelayMs && input.chunkDelayMs > 0 && i < chunks.length - 1) {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, input.chunkDelayMs);
            abortController.signal.addEventListener(
              'abort',
              () => {
                clearTimeout(t);
                resolve();
              },
              { once: true },
            );
          });
        }
      }
      if (!aborted) {
        for (const rem of lineBuffer.flush()) {
          const cont = await processLine(rem);
          if (!cont) break;
        }
      }
    } finally {
      if (s.activeAbort === abortController) {
        s.activeAbort = null;
      }
      if (s.state === 'running_dsl') {
        s.state = 'ready';
      }
      s.updatedAt = Date.now();
    }

    const streamFinishedAtMs = Date.now();
    return {
      pilotSessionId: s.pilotSessionId,
      ok: !aborted,
      aborted,
      abortReason,
      awaitingApprovalId,
      steps,
      streamStartedAtMs,
      streamFinishedAtMs,
      firstLineExecutedBeforeStreamEnd:
        firstExecutedAtMs > 0 && firstExecutedAtMs <= streamFinishedAtMs,
      queueLengthAfter: s.queuedActions.length,
      countdownAutoSendAllowed: false,
    };
  }

  stopAll(): void {
    for (const s of this.sessions.values()) {
      s.native?.stop();
      s.activeAbort?.abort('daemon_stopping');
      s.queuedActions = [];
      s.state = 'stopped';
    }
    this.sessions.clear();
  }
}
