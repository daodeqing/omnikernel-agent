import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Crosshair,
  EyeOff,
  FileCode2,
  Globe,
  Hand,
  OctagonAlert,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Terminal,
  X,
} from 'lucide-react';
import type {
  BrowserAdapterMode,
  BrowserDslStreamResult,
  BrowserElementRef,
  BrowserEvidenceRecord,
  BrowserPageSnapshot,
  BrowserSessionView,
} from '../../../src/types';
import { api } from '../lib/api';
import { containsCredential } from '../lib/credential-guard';
import { useI18n } from '../lib/i18n';

export interface ControlledBrowserBarProps {
  sessionId?: string;
  spaceId?: string;
  onClose?: () => void;
  onWorkspaceEdited?: () => Promise<void>;
}

interface BrowserCapabilitiesState {
  enabled: boolean;
  available: boolean;
  adapterMode: BrowserAdapterMode;
  driverAvailable?: boolean;
  restrictedToLocalTestOrigins?: boolean;
  executablePath?: string | null;
  reason?: string;
}

const DOUBLE_ESC_WINDOW_MS = 450;

export const ControlledBrowserBar: React.FC<ControlledBrowserBarProps> = ({
  sessionId = 'default-session',
  spaceId,
  onClose,
  onWorkspaceEdited,
}) => {
  const { locale } = useI18n();
  const isEn = locale === 'en';

  const [caps, setCaps] = useState<BrowserCapabilitiesState | null>(null);
  const [targetUrl, setTargetUrl] = useState('http://127.0.0.1:4173');
  const [browserSession, setBrowserSession] = useState<BrowserSessionView | null>(null);
  const [snapshot, setSnapshot] = useState<BrowserPageSnapshot | null>(null);
  const [pickedElement, setPickedElement] = useState<BrowserElementRef | null>(null);
  const [ambiguousCandidates, setAmbiguousCandidates] = useState<BrowserElementRef[]>([]);
  const [evidence, setEvidence] = useState<BrowserEvidenceRecord[]>([]);
  const [dslInput, setDslInput] = useState('scroll down 120\ndone');
  const [useFastDecision, setUseFastDecision] = useState(false);
  const [dslResult, setDslResult] = useState<BrowserDslStreamResult | null>(null);
  const [pickQuery, setPickQuery] = useState('');
  const [fieldText, setFieldText] = useState('');
  const [editFilePath, setEditFilePath] = useState('');
  const [editContent, setEditContent] = useState('');
  const [editConfirmOpen, setEditConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const lastEscTimeRef = useRef<number | null>(null);
  const lifecycle = useRef(0);

  useEffect(() => {
    let mounted = true;
    const initial = lifecycle.current;
    void Promise.all([api.getBrowserCapabilities(), api.listBrowserSessions()]).then(([c, list]) => {
      if (!mounted) return;
      setCaps(c);
      // A slow initial list cannot replace a just-started or stopped session,
      // or show a snapshot from another conversation.
      const previous = list.sessions.find(s => s.sessionId === sessionId && s.state !== 'closed');
      if (previous && initial === lifecycle.current) {
        setBrowserSession(previous);
        setTargetUrl(previous.currentUrl);
        setSnapshot(previous.lastSnapshot ?? null);
      }
    }).catch(err => {
      if (mounted) setError(err instanceof Error ? err.message : String(err));
    });
    return () => { mounted = false; };
  }, [sessionId]);

  const handleEmergencyStop = useCallback(
    async (reason = 'double_esc') => {
      if (!browserSession) return;
      try {
        const revision = ++lifecycle.current;
        const res = await api.browserEmergencyStop(browserSession.browserSessionId, reason);
        if (revision !== lifecycle.current) return;
        setBrowserSession(res.session);
        setPickedElement(null);
        setFieldText('');
        setNotice(
          isEn
            ? `Emergency stop engaged (${reason}). Action queue cleared (${res.session.queuedActionCount}).`
            : '已急停，已清空待执行操作。',
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [browserSession, isEn],
  );

  // The first Esc can arrive as soon as the ready badge is painted.
  useLayoutEffect(() => { lastEscTimeRef.current = null; }, [browserSession?.browserSessionId]);
  useLayoutEffect(() => {
    if (!browserSession || browserSession.state === 'closed') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.repeat) return;
      const now = e.timeStamp;
      if (lastEscTimeRef.current !== null && now - lastEscTimeRef.current <= DOUBLE_ESC_WINDOW_MS) {
        lastEscTimeRef.current = null;
        e.preventDefault();
        void handleEmergencyStop('double_esc');
      } else {
        // The first press must not dismiss a narrow drawer and unmount
        // the emergency stop listener before the second keystroke.
        if (document.querySelector('[data-inspector-layout=drawer] [data-testid=controlled-browser-panel]')) {
          e.preventDefault();
        }
        lastEscTimeRef.current = now;
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [browserSession, handleEmergencyStop]);

  const refreshEvidence = useCallback(async (bsId: string) => {
    try {
      const res = await api.listBrowserEvidence(bsId);
      setEvidence(res.evidence ?? []);
    } catch {
      // non-fatal
    }
  }, []);

  const handleStart = async () => {
    if (!targetUrl.trim() || browserSession) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    setDslResult(null);
    setPickedElement(null);
    setAmbiguousCandidates([]);
    try {
      const revision = ++lifecycle.current;
      const res = await api.startBrowserSession({
        sessionId,
        spaceId,
        url: targetUrl.trim(),
      });
      if (revision !== lifecycle.current) return;
      if (!res.ok || !res.session) {
        setError(res.error || (isEn ? 'Failed to launch browser session' : '启动隔离浏览器失败'));
        return;
      }
      setBrowserSession(res.session);
      setSnapshot(res.snapshot ?? res.session.lastSnapshot ?? null);
      await refreshEvidence(res.session.browserSessionId);
      if (revision !== lifecycle.current) return;
      setNotice(
        isEn
          ? 'Isolated browser started. Press Esc twice to stop.'
          : '已打开独立浏览器。连按两次 Esc 急停。',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleInspect = async () => {
    if (!browserSession) return;
    setBusy(true);
    setError(null);
    try {
      const revision = lifecycle.current;
      const res = await api.inspectBrowserSession(browserSession.browserSessionId);
      if (revision !== lifecycle.current) return;
      if (res.session) setBrowserSession(res.session);
      setSnapshot(res.snapshot);
      setPickedElement(null);
      setFieldText('');
      await refreshEvidence(browserSession.browserSessionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePick = async (explicitRefId?: string) => {
    if (!browserSession) return;
    setBusy(true);
    setError(null);
    setAmbiguousCandidates([]);
    setPickedElement(null);
    setFieldText('');
    setEditConfirmOpen(false);
    setEditFilePath('');
    setEditContent('');
    try {
      const revision = lifecycle.current;
      const query = explicitRefId
        ? { refId: explicitRefId }
        : /^(?:el_v\d+_|ref_)\d+$/.test(pickQuery.trim())
          ? { refId: pickQuery.trim() }
          : pickQuery.trim()
            ? { name: pickQuery.trim() }
            : snapshot?.elements[0]
              ? { refId: snapshot.elements[0].refId }
              : { role: 'button' };
      const res = await api.pickBrowserElement(browserSession.browserSessionId, query);
      if (revision !== lifecycle.current) return;
      if (res.snapshot) setSnapshot(res.snapshot);
      if (!res.ok) {
        if (res.candidates && res.candidates.length > 0) {
          setAmbiguousCandidates(res.candidates);
        }
        setError(res.code === 'ELEMENT_NOT_FOUND'
          ? (isEn ? 'No match. Choose again from the updated list.' : '未找到该控件，请从更新后的列表重新选择。')
          : res.code === 'AMBIGUOUS_ELEMENT_REF'
            ? (isEn ? 'Choose one of the matches.' : '有多个匹配项，请选择一个。')
            : res.error || res.code || (isEn ? 'Element pick failed' : '未找到控件'));
        return;
      }
      if (res.pickedElement) {
        setPickedElement(res.pickedElement);
        const hintPath =
          res.pickedElement.sourceHints?.sourceFile ||
          res.pickedElement.sourceHints?.workspaceCandidates?.[0] ||
          '';
        if (hintPath) {
          setEditFilePath(hintPath);
        }
        setNotice(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // One explicit click, using the exact inspected version and the normal
  // browser approval path. No model call or automatic retry on a changed DOM.
  const actOnPicked = async () => {
    if (!pickedElement || busy || browserSession?.state !== 'ready' ||
        pickedElement.isSensitiveInput || pickedElement.disabled) return;
    const entering = pickedElement.role === 'textbox';
    if (entering && (!fieldText || containsCredential(fieldText))) return;
    const revision = lifecycle.current;
    const { refId, tabId, frameId, docVersion } = pickedElement;
    setBusy(true);
    setError(null);
    setNotice(null);
    setFieldText('');
    setPickedElement(null);
    try {
      const result = await api.executeBrowserAction(browserSession.browserSessionId, {
        action: entering ? 'type' : 'click', refId, tabId, frameId, docVersion,
        ...(entering ? { text: fieldText } : {}), useFastDecisionModel: false,
      });
      if (revision !== lifecycle.current) return;
      if (result.session) {
        setBrowserSession(result.session);
        setSnapshot(result.session.lastSnapshot ?? null);
      }
      if (!result.ok) {
        if (result.code === 'STALE_ELEMENT_REF' || result.code === 'ELEMENT_NOT_FOUND') {
          await handleInspect();
          if (revision === lifecycle.current) setError(isEn
            ? 'Page changed. No action was taken. Select the control again.'
            : '网页已变化，未执行操作。请重新选择控件。');
          return;
        }
        setError(result.approvalId
          ? (isEn ? 'Waiting for approval. Nothing submitted.' : '等待审批，尚未提交。')
          : (isEn ? 'Paused. Check the current page.' : '已暂停，请核对当前网页。'));
        return;
      }
      setNotice(entering ? (isEn ? 'Text entered.' : '已填写文字。') : (isEn ? 'Clicked. Check the updated page.' : '已点击，请核对页面变化。'));
      await refreshEvidence(browserSession.browserSessionId);
    } catch {
      if (revision === lifecycle.current) setError(isEn
        ? 'Could not verify the result. Refresh the page details before retrying.'
        : '未确认操作结果，请刷新页面信息后再决定是否重试。');
    } finally { setBusy(false); }
  };

  const handleTakeover = async () => {
    if (!browserSession) return;
    setError(null);
    try {
      const revision = lifecycle.current;
      const res = await api.browserTakeover(browserSession.browserSessionId, 'manual');
      if (revision !== lifecycle.current) return;
      setBrowserSession(res.session);
      setNotice(
        isEn
          ? 'Human takeover active: queue cleared, screenshots and agent input paused.'
          : '人工接管中：队列已清空，自动采集与代理输入已暂停。',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePhysicalViewportTouch = async (kind: 'click' | 'keydown') => {
    if (!browserSession) return;
    if (browserSession.state !== 'ready' && browserSession.state !== 'running_dsl') return;
    try {
      const revision = lifecycle.current;
      const res = await api.browserHumanInput(browserSession.browserSessionId, kind);
      if (revision !== lifecycle.current) return;
      setBrowserSession(res.session);
      if (res.session.state === 'human_takeover') {
        setNotice(
          isEn
            ? `Human ${kind} detected -> auto-paused into takeover (queue cleared to ${res.session.queuedActionCount}).`
            : `检测到人工${kind === 'click' ? '点击' : '按键'} -> 已自动切换接管暂停（队列归零：${res.session.queuedActionCount}）。`,
        );
      }
    } catch {
      // ignore non-fatal touch notice errors
    }
  };

  const handleHandback = async () => {
    if (!browserSession) return;
    setBusy(true);
    setError(null);
    try {
      const revision = lifecycle.current;
      const res = await api.browserHandback(browserSession.browserSessionId);
      if (revision !== lifecycle.current) return;
      setBrowserSession(res.session);
      if (res.snapshot) setSnapshot(res.snapshot);
      setPickedElement(null);
      await refreshEvidence(res.session.browserSessionId);
      setNotice(
        isEn
          ? `Control handed back and page re-verified at docVersion v${res.session.docVersion}.`
          : `已交还控制权并重验页面，当前文档版本 v${res.session.docVersion}（旧引用已失效）。`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRunStreamingDsl = async () => {
    if (!browserSession) return;
    const dslLines = dslInput
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (dslLines.length === 0) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const revision = lifecycle.current;
      const res = await api.streamBrowserDsl(browserSession.browserSessionId, {
        dslLines,
        useFastDecisionModel: useFastDecision,
      });
      if (revision !== lifecycle.current) return;
      setPickedElement(null);
      setFieldText('');
      setDslResult(res);
      if (res.session) {
        setBrowserSession(res.session);
        if (res.session.lastSnapshot) setSnapshot(res.session.lastSnapshot);
      }
      await refreshEvidence(browserSession.browserSessionId);
      if (res.awaitingApprovalId) {
        setNotice(
          isEn
            ? 'External submit action suspended in SafetyGuard. Explicit human approval is required (no auto-send countdown).'
            : '高危外部提交已挂起至安全审批队列，须人工显式确认（绝不倒计时自动发送）。',
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleApplyConfirmedEdit = async () => {
    if (!browserSession || !editFilePath.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.browserApplyEdit(browserSession.browserSessionId, {
        filePath: editFilePath.trim(),
        content: editContent,
        confirmed: true,
      });
      if (!res.ok) {
        setError(res.error || (isEn ? 'Workspace write blocked' : '写入被安全护栏拦截'));
        return;
      }
      setEditConfirmOpen(false);
      setNotice(
        isEn
          ? `Confirmed workspace edit written (Checkpoint ${res.checkpointId ?? 'created'}).`
          : `已保存文件，可撤销（${res.checkpointId ?? '已记录'}）。`,
      );
      await onWorkspaceEdited?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCloseSession = async () => {
    if (!browserSession) return;
    setBusy(true);
    try {
      ++lifecycle.current;
      await api.closeBrowserSession(browserSession.browserSessionId);
      ++lifecycle.current;
      setBrowserSession(null);
      setNotice(null);
      setError(null);
      setSnapshot(null);
      setPickedElement(null);
      setEvidence([]);
      setDslResult(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const stateLabel = (st?: string): string => {
    switch (st) {
      case 'ready':
        return isEn ? 'Ready' : '就绪';
      case 'running_dsl':
        return isEn ? 'Running' : '正在执行';
      case 'human_takeover':
        return isEn ? 'Human Takeover' : '人工接管暂停';
      case 'awaiting_submit_approval':
        return isEn ? 'Awaiting Approval' : '等待高危提交审批';
      case 'emergency_stopped':
        return isEn ? 'Emergency Stopped' : '已急停';
      case 'closed':
        return isEn ? 'Closed' : '已关闭';
      default:
        return isEn ? 'Idle' : '未启动';
    }
  };

  return (
    <div
      data-testid="controlled-browser-panel"
      className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs shrink-0 max-h-[80%] overflow-y-auto [container-type:inline-size] [overflow-wrap:anywhere]"
    >
      {/* Header & Lifecycle Controls */}
      <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <Globe className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" strokeWidth={1.5} />
          <span className="font-semibold text-[var(--fg-primary)]">
            {isEn ? 'Isolated Controlled Browser' : '隔离受控浏览器'}
          </span>
          <span
            data-testid="browser-state-badge"
            className={`px-1.5 py-0.5 rounded-[4px] text-[10px] font-medium border ${
              browserSession?.state === 'emergency_stopped'
                ? 'border-[var(--status-danger)] text-[var(--status-danger)] bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)]'
                : browserSession?.state === 'human_takeover' ||
                    browserSession?.state === 'awaiting_submit_approval'
                  ? 'border-[var(--status-warn)] text-[var(--status-warn)] bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)]'
                  : browserSession
                    ? 'border-[var(--status-ok)] text-[var(--status-ok)] bg-[color-mix(in_srgb,var(--status-ok)_10%,transparent)]'
                    : 'border-[var(--border-subtle)] text-[var(--fg-muted)] bg-[var(--bg-canvas)]'
            }`}
          >
            {stateLabel(browserSession?.state)}
          </span>
          {!!browserSession?.queuedActionCount && (
            <span className="text-[10px] text-[var(--fg-muted)] tabular-nums">
              {isEn ? 'Queued' : '待执行'} {browserSession.queuedActionCount}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {browserSession && (
            <>
              <button
                type="button"
                data-testid="browser-pick-btn"
                disabled={busy || browserSession.state === 'human_takeover'}
                onClick={() => void handlePick()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] hover:border-[var(--accent)] disabled:opacity-45 cursor-pointer"
              >
                <Crosshair className="w-3 h-3" strokeWidth={1.5} />
                <span>{isEn ? 'Pick' : '点选'}</span>
              </button>
              <button
                type="button"
                data-testid="browser-takeover-btn"
                disabled={busy || browserSession.state === 'human_takeover'}
                onClick={() => void handleTakeover()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--status-warn)]/60 bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)] text-[var(--status-warn)] disabled:opacity-45 cursor-pointer"
              >
                <Hand className="w-3 h-3" strokeWidth={1.5} />
                <span>{isEn ? 'Takeover' : '接管'}</span>
              </button>
              <button
                type="button"
                data-testid="browser-handback-btn"
                disabled={busy}
                onClick={() => void handleHandback()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--status-ok)]/60 bg-[color-mix(in_srgb,var(--status-ok)_10%,transparent)] text-[var(--status-ok)] disabled:opacity-45 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
                <span>{isEn ? 'Handback' : '交还'}</span>
              </button>
              <button
                type="button"
                data-testid="browser-stop-btn"
                onClick={() => void handleEmergencyStop('button_stop')}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[color-mix(in_srgb,var(--status-danger)_14%,transparent)] text-[var(--status-danger)] font-medium cursor-pointer"
              >
                <OctagonAlert className="w-3 h-3" strokeWidth={1.5} />
                <span>{isEn ? 'Stop (Esc x2)' : '急停 (双击 Esc)'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleCloseSession()}
                title={isEn ? 'Close isolated context' : '关闭隔离浏览器'}
                className="px-1.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
              >
                {isEn ? 'End' : '结束'}
              </button>
            </>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label={isEn ? 'Close browser panel' : '收起浏览器面板'}
              className="p-1 rounded text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
          )}
        </div>
      </div>

      <div className="p-3 space-y-2.5">
        {caps && <div data-testid="browser-diagnostics" className="text-[11px] text-[var(--fg-muted)] leading-relaxed">
          {!caps.enabled ? (isEn ? 'Enable Controlled Browser in the capabilities panel.' : '请先在能力面板开启隔离浏览器。')
            : caps.available && (caps.restrictedToLocalTestOrigins
              ? (isEn ? 'Authorized local pages only. No OS network isolation on this host.' : '当前系统未启用网络隔离，仅能操控授权的本机网页。')
              : (isEn ? 'Isolated browser. Authorized origins only.' : '独立浏览器，仅限授权站点。'))}
        </div>}
        {/* Launch bar */}
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            type="text"
            readOnly={!!browserSession}
            value={browserSession?.currentUrl ?? targetUrl}
            onChange={(e) => setTargetUrl(e.target.value)}
            placeholder="http://127.0.0.1:4173"
            aria-label={isEn ? 'Authorized URL' : '授权目标地址'}
            className="flex-1 min-w-[180px] px-2.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] omni-mono text-[11px] focus:outline-none focus:border-[var(--accent)]"
          />
          {!browserSession && <button
            type="button"
            data-testid="browser-start-btn"
            disabled={busy || !targetUrl.trim() || !!caps && (!caps.enabled || !caps.available)}
            onClick={() => void handleStart()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] font-medium disabled:opacity-45 cursor-pointer"
          >
            <Play className="w-3 h-3 fill-current" strokeWidth={1.5} />
            <span>{isEn ? 'Start Isolated' : '开始隔离浏览'}</span>
          </button>}
          {browserSession && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleInspect()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" strokeWidth={1.5} />
              <span>{isEn ? 'Inspect' : '刷新'}</span>
            </button>
          )}
        </div>

        {caps && !caps.available && (
          <div className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--status-warn)] bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)] text-[11px] text-[var(--status-warn)] flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
            <span>{caps.driverAvailable === false
              ? (isEn ? 'Browser driver missing or disabled. Check the desktop package.' : '浏览器驱动缺失或被停用，请检查安装包。')
              : caps.reason || (isEn ? 'Install Chrome, Chromium or Edge.' : '未检测到 Chrome、Chromium 或 Edge。')}</span>
          </div>
        )}

        {notice && (
          <div className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] text-[var(--fg-primary)]">
            {notice}
          </div>
        )}

        {error && (
          <div className="px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] text-[11px] text-[var(--status-danger)]">
            {error}
          </div>
        )}

        {browserSession && (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,310px),1fr))] gap-2.5">
            {/* Left: Interactive Touch-to-Takeover Surface & Elements */}
            <div
              data-testid="browser-touch-stage"
              tabIndex={0}
              onPointerDown={e => {
                if (!(e.target as HTMLElement).closest('button, input, textarea, label, summary')) void handlePhysicalViewportTouch('click');
              }}
              onKeyDown={e => {
                if (e.key !== 'Escape' && e.target === e.currentTarget) void handlePhysicalViewportTouch('keydown');
              }}
              className="p-2.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2 focus:outline-none focus:border-[var(--accent)]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="font-medium text-[var(--fg-primary)] truncate">
                  {snapshot?.title || browserSession.currentUrl}
                </span>
                <span className="text-[10px] text-[var(--fg-muted)] shrink-0">
                  {isEn ? 'Click background to take over' : '点空白处接管'}
                </span>
              </div>

              {snapshot?.frames.some((f) => f.crossOrigin) && (
                <div className="px-2 py-1 rounded bg-[color-mix(in_srgb,var(--status-warn)_10%,transparent)] text-[10px] text-[var(--status-warn)] flex items-center gap-1">
                  <ShieldAlert className="w-3 h-3 shrink-0" strokeWidth={1.5} />
                  <span>
                    {isEn
                      ? 'Cross-origin iframe detected (marked non-inspectable).'
                      : '此页含其他网站的嵌入内容，无法读取其中的控件。'}
                  </span>
                </div>
              )}

              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={pickQuery}
                  onChange={(e) => setPickQuery(e.target.value)}
                  placeholder={isEn ? 'Ref ID or element name...' : '查找控件名称或编号…'}
                  className="flex-1 min-w-0 px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px]"
                />
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handlePick();
                  }}
                  className="px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11px] hover:border-[var(--accent)] cursor-pointer"
                >
                  {isEn ? 'Locate' : '定位'}
                </button>
              </div>

              {ambiguousCandidates.length > 0 && (
                <div className="p-2 rounded border border-[var(--status-warn)] bg-[color-mix(in_srgb,var(--status-warn)_8%,transparent)] space-y-1 text-[10px]">
                  <div className="font-medium text-[var(--status-warn)]">
                    {isEn
                      ? `Ambiguous target (${ambiguousCandidates.length} candidates) — pick exact ref:`
                      : `命中多个候选元素（${ambiguousCandidates.length} 个），请显式指定：`}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {ambiguousCandidates.map((c) => (
                      <button
                        key={c.refId}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handlePick(c.refId);
                        }}
                        className="px-1.5 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono cursor-pointer"
                      >
                        {c.refId}: {c.name || c.tagName}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {snapshot && snapshot.elements.length > 0 && (
                <div className="max-h-28 overflow-y-auto space-y-1">
                  {snapshot.elements.map((el) => (
                    <button
                      key={el.refId}
                      data-testid="browser-element"
                      type="button" disabled={busy || browserSession.state === 'emergency_stopped'}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handlePick(el.refId);
                      }}
                      className={`w-full text-left px-2 py-1 rounded-[var(--radius-sm)] border flex items-center justify-between gap-2 text-[11px] cursor-pointer ${
                        pickedElement?.refId === el.refId
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)]'
                      }`}
                    >
                      <span className="truncate">
                        <span className="omni-mono text-[10px] text-[var(--fg-muted)] mr-1">
                          {el.refId}
                        </span>
                        {el.role} · {el.name || el.tagName}
                      </span>
                      {el.isSensitiveInput && (
                        <span className="inline-flex items-center gap-0.5 text-[10px] text-[var(--status-warn)] shrink-0">
                          <EyeOff className="w-2.5 h-2.5" strokeWidth={1.5} />
                          <span>{isEn ? 'Protected' : '受保护'}</span>
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}

              {pickedElement && (
                <div className="p-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] space-y-1.5 text-[10px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--fg-primary)]">
                      {pickedElement.refId} ({pickedElement.tagName}) · v{pickedElement.docVersion}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditConfirmOpen((v) => !v);
                      }}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[var(--accent)] text-[var(--accent)] cursor-pointer"
                    >
                      <FileCode2 className="w-3 h-3" strokeWidth={1.5} />
                      <span>{isEn ? 'Edit Source' : '编辑源码'}</span>
                    </button>
                  </div>
                  {pickedElement.isSensitiveInput || pickedElement.disabled ? (
                    <p data-testid="browser-protected" className="text-[var(--fg-muted)]">{isEn ? 'Protected or unavailable control.' : '此控件受保护或暂不可用。'}</p>
                  ) : ['button', 'link', 'tab', 'checkbox', 'textbox'].includes(pickedElement.role) && (
                    <div data-testid="browser-selection" className="space-y-1.5 text-xs">
                      <div className="font-medium">{pickedElement.name || pickedElement.tagName}</div>
                      {pickedElement.role === 'textbox' && <>
                        <input data-testid="browser-field" type="text" autoComplete="off" spellCheck={false} maxLength={1024}
                          className="w-full min-w-0 p-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
                          placeholder={isEn ? 'Plain text only. No passwords or keys.' : '输入普通文字，请勿填写密码或密钥'}
                          value={fieldText} onChange={e => setFieldText(e.target.value)} />
                        {containsCredential(fieldText) && <p role="alert" className="text-[var(--status-warn)]">
                          {isEn ? 'Looks like a credential. Input blocked.' : '疑似密钥，已阻止填写。'}
                        </p>}
                      </>}
                      <button data-testid="browser-act" type="button" onClick={() => void actOnPicked()}
                        disabled={busy || browserSession.state !== 'ready' || (pickedElement.role === 'textbox' && (!fieldText || containsCredential(fieldText)))}
                        className="rounded-[var(--radius-sm)] bg-[var(--accent)] text-[var(--accent-fg)] px-2.5 py-1.5 disabled:opacity-50">
                        {pickedElement.role === 'textbox' ? (isEn ? 'Enter text' : '填写文字') :
                          pickedElement.isSubmitLike ? (isEn ? 'Request approval' : '申请确认') : (isEn ? 'Click' : '点击')}
                      </button>
                    </div>
                  )}
                  {pickedElement.sourceHints && (
                    <div className="omni-mono text-[var(--fg-muted)] truncate">
                      {isEn ? 'Source:' : '源码线索：'}
                      {pickedElement.sourceHints.sourceFile
                        ? `${pickedElement.sourceHints.sourceFile}${pickedElement.sourceHints.sourceLine ? `:${pickedElement.sourceHints.sourceLine}` : ''}`
                        : pickedElement.sourceHints.workspaceCandidates?.join(', ') ||
                          pickedElement.sourceHints.selectorHint ||
                          '-'}
                    </div>
                  )}
                  {editConfirmOpen && (
                    <div
                      className="pt-1.5 border-t border-[var(--border-subtle)] space-y-1.5"
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      <input
                        type="text"
                        value={editFilePath}
                        onChange={(e) => setEditFilePath(e.target.value)}
                        placeholder={isEn ? 'Relative workspace file path' : '工作区相对文件路径'}
                        className="w-full px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] omni-mono"
                      />
                      <textarea
                        rows={2}
                        value={editContent}
                        onChange={(e) => setEditContent(e.target.value)}
                        placeholder={isEn ? 'New file content (writes via Checkpoint Undo)...' : '输入新文件内容，保存后可撤销…'}
                        className="w-full px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] omni-mono"
                      />
                      <button
                        type="button"
                        disabled={busy || !editFilePath.trim()}
                        onClick={() => void handleApplyConfirmedEdit()}
                        className="px-2 py-1 rounded bg-[var(--accent)] text-[var(--accent-fg)] font-medium disabled:opacity-45 cursor-pointer"
                      >
                        {isEn ? 'Confirm & Write (Checkpoint)' : '确认写入'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Right: Streaming Action DSL + Evidence */}
            <div className="p-2.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1 font-medium text-[var(--fg-primary)]">
                  <Terminal className="w-3 h-3 text-[var(--accent)]" strokeWidth={1.5} />
                  <span>{isEn ? 'Commands' : '批量操作'}</span>
                </span>
                <label className="inline-flex items-center gap-1 text-[10px] text-[var(--fg-muted)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={useFastDecision}
                    onChange={(e) => setUseFastDecision(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  <span>{isEn ? 'Model check · may incur charges' : '让模型检查 · 可能计费'}</span>
                </label>
              </div>
              <textarea
                rows={3}
                value={dslInput}
                onChange={(e) => setDslInput(e.target.value)}
                data-testid="browser-dsl"
                placeholder={'click el_v20001_1\ntype el_v20001_2 "hello"\nscroll down 200\ndone'}
                className="w-full px-2 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] omni-mono text-[11px] focus:outline-none focus:border-[var(--accent)]"
              />
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] text-[var(--fg-muted)]">
                  {isEn
                    ? 'External submits always pause for approval (zero auto-send).'
                    : '对外提交前会请求确认。'}
                </span>
                <button
                  type="button"
                  disabled={busy || browserSession.state === 'human_takeover'}
                  onClick={() => void handleRunStreamingDsl()}
                  className="px-2.5 py-1 rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium disabled:opacity-45 cursor-pointer shrink-0"
                >
                  {isEn ? 'Run commands' : '逐行执行'}
                </button>
              </div>

              {dslResult && (
                <div className="space-y-1 text-[10px] omni-mono border-t border-[var(--border-subtle)] pt-1.5">
                  {dslResult.steps.map((st) => (
                    <div key={st.lineIndex} className="flex items-center justify-between gap-2">
                      <span className="truncate text-[var(--fg-primary)]">
                        #{st.lineIndex + 1} {st.rawLine}
                      </span>
                      <span className="text-[var(--fg-muted)] shrink-0">
                        {st.status}
                        {st.classification.roleUsed ? ` · ${st.classification.roleUsed}` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {evidence.length > 0 && (
                <div className="border-t border-[var(--border-subtle)] pt-1.5 space-y-1 text-[10px]">
                  <div className="font-medium text-[var(--fg-muted)]">
                    {isEn ? `Desensitized Evidence (${evidence.length})` : `脱敏前后证据（${evidence.length}）`}
                  </div>
                  <div className="max-h-16 overflow-y-auto space-y-0.5">
                    {evidence.slice(0, 6).map((ev) => (
                      <div key={ev.evidence_id} className="flex items-center justify-between gap-2 text-[var(--fg-muted)]">
                        <span className="truncate">
                          {ev.phase} · {ev.action_kind} · v{ev.doc_version}
                        </span>
                        <span className="shrink-0">
                          {ev.screenshot_suppressed
                            ? isEn
                              ? 'Screenshot Suppressed'
                              : '已屏蔽截图'
                            : isEn
                              ? 'Captured'
                              : '已采集'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
