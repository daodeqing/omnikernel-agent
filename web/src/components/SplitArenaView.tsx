import React, { useEffect, useState } from 'react';
import {
  Check,
  Columns2,
  Eye,
  EyeOff,
  Loader2,
  Play,
  Scale,
  Trophy,
  X,
} from 'lucide-react';
import type { ArenaCandidateResult, ArenaRunResult } from '../../../src/types';
import { useI18n } from '../lib/i18n';
import { MemoMarkdown } from './MemoMarkdown';

export interface LiveArenaCandidate {
  content: string;
  thinking?: string;
  done?: boolean;
  modelId?: string;
  label?: string;
  latencyMs?: number;
  error?: string;
}

export interface SplitArenaViewProps {
  availableModels: string[];
  defaultJudgeModelId: string;
  sessionId: string;
  liveCandidates?: Record<string, LiveArenaCandidate>;
  onRunArena: (req: {
    prompt: string;
    modelIds: string[];
    blind: boolean;
    judgeModelId?: string;
    sessionId?: string;
  }) => Promise<ArenaRunResult>;
  onAdoptCandidate: (candidate: ArenaCandidateResult, prompt: string) => Promise<void>;
  onClose: () => void;
}

function getGridClass(count: number): string {
  if (count <= 2) return 'grid-cols-1 min-[760px]:grid-cols-2';
  if (count === 3) return 'grid-cols-1 min-[960px]:grid-cols-3';
  return 'grid-cols-1 min-[760px]:grid-cols-2 min-[1280px]:grid-cols-4';
}

function isImeComposing(e: React.KeyboardEvent): boolean {
  return Boolean(e.nativeEvent.isComposing) || e.keyCode === 229;
}

export const SplitArenaView: React.FC<SplitArenaViewProps> = ({
  availableModels,
  defaultJudgeModelId,
  sessionId,
  liveCandidates,
  onRunArena,
  onAdoptCandidate,
  onClose,
}) => {
  const { locale, t } = useI18n();
  const seedModels = availableModels.slice(0, 4);

  const [prompt, setPrompt] = useState('');
  const [selectedModels, setSelectedModels] = useState<string[]>(seedModels);
  const [customModel, setCustomModel] = useState('');
  const [blind, setBlind] = useState(true);
  const [revealed, setRevealed] = useState(false);
  const [judgeModelId, setJudgeModelId] = useState(defaultJudgeModelId);
  const [useJudge, setUseJudge] = useState(false);
  const [running, setRunning] = useState(false);
  const [judging, setJudging] = useState(false);
  const [result, setResult] = useState<ArenaRunResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (defaultJudgeModelId && !judgeModelId) {
      setJudgeModelId(defaultJudgeModelId);
    }
  }, [defaultJudgeModelId, judgeModelId]);

  useEffect(() => {
    if (selectedModels.length === 0 && availableModels.length > 0) {
      setSelectedModels(availableModels.slice(0, Math.min(4, availableModels.length)));
    }
  }, [availableModels, selectedModels.length]);

  const allPool = Array.from(new Set([...availableModels, ...selectedModels].filter(Boolean)));

  const toggleModel = (modelId: string) => {
    setSelectedModels((prev) => {
      if (prev.includes(modelId)) {
        return prev.length > 2 ? prev.filter((m) => m !== modelId) : prev;
      }
      if (prev.length >= 4) {
        return [...prev.slice(1), modelId];
      }
      return [...prev, modelId];
    });
  };

  const addCustomModel = () => {
    const clean = customModel.trim();
    if (!clean) return;
    if (!selectedModels.includes(clean)) {
      setSelectedModels((prev) =>
        prev.length >= 4 ? [...prev.slice(1), clean] : [...prev, clean],
      );
    }
    setCustomModel('');
  };

  const executeArena = async (withJudge: boolean, judgeOnly = false) => {
    const cleanPrompt =
      (judgeOnly ? result?.prompt : prompt.trim()) || prompt.trim() || result?.prompt || '';
    if (!cleanPrompt || selectedModels.length < 2) return;
    if (judgeOnly) {
      setJudging(true);
    } else {
      setRunning(true);
      setJudging(withJudge);
      setRevealed(false);
      setResult(null);
    }
    setError(null);
    try {
      const res = await onRunArena({
        prompt: cleanPrompt,
        modelIds: selectedModels.slice(0, 4),
        blind,
        judgeModelId: withJudge ? judgeModelId || defaultJudgeModelId : undefined,
        sessionId,
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
      setJudging(false);
    }
  };

  const handleAdopt = async (candidate: ArenaCandidateResult) => {
    setRevealed(true);
    await onAdoptCandidate(candidate, result?.prompt || prompt);
  };

  const liveEntries = liveCandidates
    ? Object.entries(liveCandidates).sort(([a], [b]) => a.localeCompare(b))
    : [];

  return (
    <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden bg-[var(--bg-canvas)] text-[var(--fg-primary)]">
      {/* Arena Header & Controls */}
      <div className="p-4 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] space-y-3 shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Columns2 className="w-4 h-4 text-[var(--accent)]" strokeWidth={1.5} />
            <h2 className="text-sm font-semibold">{t.arena.title}</h2>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setBlind((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--radius-sm)] text-xs border cursor-pointer ${
                blind
                  ? 'border-[var(--status-info)] bg-[color-mix(in_srgb,var(--status-info)_12%,transparent)] text-[var(--status-info)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-muted)]'
              }`}
            >
              {blind && !revealed ? (
                <EyeOff className="w-3.5 h-3.5" strokeWidth={1.5} />
              ) : (
                <Eye className="w-3.5 h-3.5" strokeWidth={1.5} />
              )}
              <span>{t.arena.blindLabel}</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] cursor-pointer"
              title={t.common.close}
              aria-label={t.common.close}
            >
              <X className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>
        </div>

        {/* Model Selector Chips */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-[var(--fg-muted)] tabular-nums">
            {t.arena.pickModelsHint}
            {selectedModels.length > 0 ? ` (${selectedModels.length}/4)` : ''}
          </span>
          {allPool.map((m) => {
            const active = selectedModels.includes(m);
            return (
              <button
                key={m}
                type="button"
                onClick={() => toggleModel(m)}
                className={`px-2.5 py-0.5 rounded-full omni-mono text-[11px] border cursor-pointer transition-colors ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
                }`}
              >
                {m}
              </button>
            );
          })}
          <input
            type="text"
            value={customModel}
            onChange={(e) => setCustomModel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !isImeComposing(e)) {
                e.preventDefault();
                addCustomModel();
              }
            }}
            placeholder={locale === 'en' ? 'Model ID' : '模型 ID'}
            className="w-36 px-2.5 py-0.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] omni-mono focus:outline-none focus:border-[var(--accent)]"
          />
        </div>

        {/* Prompt Input */}
        <div className="flex flex-col min-[760px]:flex-row gap-2">
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={2}
            placeholder={t.arena.promptPlaceholder}
            className="flex-1 px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs focus:outline-none focus:border-[var(--accent)] resize-none"
          />
          <div className="flex items-center gap-2 shrink-0">
            <label className="inline-flex items-center gap-1.5 text-xs text-[var(--fg-muted)] px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] cursor-pointer">
              <input
                type="checkbox"
                checked={useJudge}
                onChange={(e) => setUseJudge(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <span>{t.arena.judgeLabel}</span>
            </label>
            <button
              type="button"
              disabled={running || judging || !prompt.trim() || selectedModels.length < 2}
              onClick={() => void executeArena(useJudge)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[var(--radius-sm)] text-xs font-medium bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-95 disabled:bg-[var(--bg-elevated)] disabled:text-[var(--fg-muted)] disabled:border disabled:border-[var(--border-subtle)] disabled:opacity-100 cursor-pointer"
            >
              {running ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
              ) : (
                <Play className="w-3.5 h-3.5 fill-current" strokeWidth={1.5} />
              )}
              <span>{running ? t.arena.runningBtn : t.arena.runBtn}</span>
            </button>
          </div>
        </div>

        {error && (
          <div className="px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[color-mix(in_srgb,var(--status-danger)_10%,transparent)] text-xs text-[var(--status-danger)]">
            {error}
          </div>
        )}
      </div>

      {/* Arena Results Columns + Judge */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {running && !result ? (
          liveEntries.length > 0 ? (
            <div className={`grid gap-3.5 ${getGridClass(liveEntries.length)}`}>
              {liveEntries.map(([candidateId, cand]) => {
                const showIdentity = !blind || revealed;
                const displayName = showIdentity
                  ? cand.modelId || cand.label || candidateId
                  : cand.label || candidateId;
                return (
                  <div
                    key={candidateId}
                    className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] flex flex-col overflow-hidden bg-[var(--bg-surface)]"
                  >
                    <div className="px-3.5 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {cand.done ? (
                          <Check
                            className="w-3.5 h-3.5 text-[var(--status-ok)] shrink-0"
                            strokeWidth={1.5}
                          />
                        ) : (
                          <Loader2
                            className="w-3.5 h-3.5 text-[var(--accent)] animate-spin shrink-0"
                            strokeWidth={1.5}
                          />
                        )}
                        <span className="font-semibold text-[var(--fg-primary)] truncate">
                          {displayName}
                        </span>
                      </div>
                      <span className="text-[11px] text-[var(--fg-muted)] tabular-nums shrink-0">
                        {cand.done
                          ? cand.latencyMs !== undefined
                            ? `${cand.latencyMs}ms`
                            : t.common.done
                          : t.common.running}
                      </span>
                    </div>

                    <div className="p-3.5 flex-1 overflow-y-auto max-h-[380px] space-y-2">
                      {cand.thinking && (
                        <details className="text-xs text-[var(--fg-muted)] bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-[var(--radius-sm)] p-2">
                          <summary className="cursor-pointer font-medium">
                            {t.chat.thinkingProcess}
                          </summary>
                          <div className="mt-1.5 whitespace-pre-wrap omni-mono text-[11px]">
                            {cand.thinking}
                          </div>
                        </details>
                      )}
                      {cand.error ? (
                        <div className="text-xs text-[var(--status-danger)]">{cand.error}</div>
                      ) : cand.content ? (
                        <MemoMarkdown content={cand.content} streaming={!cand.done} />
                      ) : (
                        <div className="text-xs text-[var(--fg-muted)]">{t.common.loading}</div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className={`grid gap-3.5 ${getGridClass(selectedModels.length)}`}>
              {selectedModels.slice(0, 4).map((m, idx) => {
                const label = blind
                  ? `${locale === 'en' ? 'Candidate' : '匿名模型'} ${String.fromCharCode(65 + idx)}`
                  : m;
                return (
                  <div
                    key={m}
                    className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] flex flex-col overflow-hidden bg-[var(--bg-surface)]"
                  >
                    <div className="px-3.5 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Loader2
                          className="w-3.5 h-3.5 text-[var(--accent)] animate-spin shrink-0"
                          strokeWidth={1.5}
                        />
                        <span className="font-semibold text-[var(--fg-primary)] truncate">
                          {label}
                        </span>
                      </div>
                      <span className="text-[11px] text-[var(--fg-muted)]">{t.common.running}</span>
                    </div>
                    <div className="p-4 text-xs text-[var(--fg-muted)]">{t.arena.runningBtn}</div>
                  </div>
                );
              })}
            </div>
          )
        ) : !result ? (
          <div className="h-full flex flex-col items-center justify-center text-center text-xs text-[var(--fg-muted)] py-12 space-y-2">
            <Columns2 className="w-7 h-7 text-[var(--accent)] opacity-65" strokeWidth={1.5} />
            <p>
              {availableModels.length < 2
                ? t.arena.waitingNotice
                : locale === 'en'
                  ? 'No results'
                  : '暂无对比结果'}
            </p>
          </div>
        ) : (
          <>
            <div className={`grid gap-3.5 ${getGridClass(result.candidates.length)}`}>
              {result.candidates.map((cand) => {
                const showIdentity = !result.blind || revealed;
                const isWinner = result.judgeReport?.winnerCandidateId === cand.candidateId;
                return (
                  <div
                    key={cand.candidateId}
                    className={`rounded-[var(--radius-md)] border flex flex-col overflow-hidden bg-[var(--bg-surface)] ${
                      isWinner ? 'border-[var(--status-ok)]' : 'border-[var(--border-subtle)]'
                    }`}
                  >
                    <div className="px-3.5 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {isWinner && (
                          <Trophy
                            className="w-3.5 h-3.5 text-[var(--status-ok)] shrink-0"
                            strokeWidth={1.5}
                          />
                        )}
                        <span className="font-semibold text-[var(--fg-primary)] truncate">
                          {showIdentity ? cand.modelId : cand.label}
                        </span>
                        {showIdentity && cand.label !== cand.modelId && (
                          <span className="text-[11px] text-[var(--fg-muted)] shrink-0">
                            ({cand.label})
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] text-[var(--fg-muted)] tabular-nums shrink-0">
                        {cand.latencyMs}ms
                      </span>
                    </div>

                    <div className="p-3.5 flex-1 overflow-y-auto max-h-[380px]">
                      {cand.error ? (
                        <div className="text-xs text-[var(--status-danger)]">{cand.error}</div>
                      ) : (
                        <MemoMarkdown content={cand.content} />
                      )}
                    </div>

                    <div className="px-3.5 py-2.5 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2 text-[11px] tabular-nums">
                      <span className="text-[var(--fg-muted)]">
                        {cand.promptTokens + cand.completionTokens} tok
                        {cand.estimatedUsd !== undefined ? ` · $${cand.estimatedUsd.toFixed(4)}` : ''}
                      </span>
                      <button
                        type="button"
                        disabled={Boolean(cand.error)}
                        onClick={() => void handleAdopt(cand)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-sm)] bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)] border border-[var(--status-ok)] hover:opacity-90 disabled:opacity-40 cursor-pointer"
                      >
                        <Check className="w-3 h-3" strokeWidth={1.5} />
                        <span>{t.arena.adoptWinnerBtn}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Automated Judge Report */}
            <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <Scale className="w-4 h-4 text-[var(--status-info)]" strokeWidth={1.5} />
                  <span className="font-semibold">
                    {locale === 'en' ? 'Judge' : '裁判评分'}
                  </span>
                  {useJudge || result.judgeReport ? (
                    <input
                      type="text"
                      value={judgeModelId}
                      onChange={(e) => setJudgeModelId(e.target.value)}
                      placeholder={t.settings.modelInputPlaceholder}
                      className="w-44 px-2.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] omni-mono focus:outline-none focus:border-[var(--accent)]"
                    />
                  ) : (
                    <details className="text-[11px] text-[var(--fg-muted)]">
                      <summary className="cursor-pointer select-none">
                        {locale === 'en' ? 'Judge model' : '指定裁判'}
                      </summary>
                      <input
                        type="text"
                        value={judgeModelId}
                        onChange={(e) => setJudgeModelId(e.target.value)}
                        placeholder={t.settings.modelInputPlaceholder}
                        className="mt-1.5 w-44 px-2.5 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] omni-mono text-[var(--fg-primary)] focus:outline-none focus:border-[var(--accent)]"
                      />
                    </details>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {result.blind && !revealed && (
                    <button
                      type="button"
                      onClick={() => setRevealed(true)}
                      className="px-2.5 py-1 rounded-[var(--radius-sm)] text-xs border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--fg-primary)] hover:border-[var(--accent)] cursor-pointer"
                    >
                      {locale === 'en' ? 'Reveal Models' : '揭晓模型'}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={judging}
                    onClick={() => void executeArena(true, true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-[var(--radius-sm)] text-xs font-medium bg-[color-mix(in_srgb,var(--status-info)_14%,transparent)] text-[var(--status-info)] border border-[var(--status-info)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                  >
                    <Scale className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>
                      {judging
                        ? t.common.running
                        : locale === 'en'
                          ? 'Score'
                          : '生成评分'}
                    </span>
                  </button>
                </div>
              </div>

              {result.judgeReport && (
                <div className="space-y-2.5 text-xs">
                  <p className="text-[var(--fg-primary)] leading-relaxed">
                    <strong className="text-[var(--status-info)]">
                      [{result.judgeReport.judgeModelId}]
                    </strong>{' '}
                    {result.judgeReport.summary}
                  </p>
                  <div className="overflow-x-auto border-t border-[var(--border-subtle)]">
                    <table className="w-full text-xs border-collapse tabular-nums">
                      <thead>
                        <tr className="bg-[var(--bg-elevated)] border-b border-[var(--border-subtle)] text-left">
                          <th className="px-3 py-2">{locale === 'en' ? 'Model' : '候选'}</th>
                          <th className="px-3 py-2">{locale === 'en' ? 'Accuracy' : '准确性'}</th>
                          <th className="px-3 py-2">{locale === 'en' ? 'Risk' : '幻觉风险'}</th>
                          <th className="px-3 py-2">{locale === 'en' ? 'Quality' : '质量'}</th>
                          <th className="px-3 py-2">{locale === 'en' ? 'Overall' : '综合评分'}</th>
                          <th className="px-3 py-2">{locale === 'en' ? 'Notes' : '点评'}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {result.judgeReport.scores.map((sc) => {
                          const cand = result.candidates.find(
                            (c) => c.candidateId === sc.candidateId,
                          );
                          const displayName =
                            !result.blind || revealed
                              ? sc.modelId
                              : cand?.label || sc.candidateId;
                          const isWinner =
                            sc.candidateId === result.judgeReport?.winnerCandidateId;
                          return (
                            <tr
                              key={sc.candidateId}
                              className={`border-b border-[var(--border-subtle)] last:border-b-0 ${
                                isWinner
                                  ? 'bg-[color-mix(in_srgb,var(--status-ok)_8%,transparent)]'
                                  : ''
                              }`}
                            >
                              <td className="px-3 py-2 font-medium omni-mono">
                                <span className="inline-flex items-center gap-1.5">
                                  <span>{displayName}</span>
                                  {isWinner && (
                                    <Trophy
                                      className="w-3.5 h-3.5 text-[var(--status-ok)] shrink-0"
                                      strokeWidth={1.5}
                                    />
                                  )}
                                </span>
                              </td>
                              <td className="px-3 py-2">{sc.accuracy}/10</td>
                              <td className="px-3 py-2">{sc.hallucinationRisk}</td>
                              <td className="px-3 py-2">{sc.codeQuality}/10</td>
                              <td className="px-3 py-2 font-semibold text-[var(--accent)]">
                                {sc.overallScore}
                              </td>
                              <td className="px-3 py-2 text-[var(--fg-muted)]">{sc.notes}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
