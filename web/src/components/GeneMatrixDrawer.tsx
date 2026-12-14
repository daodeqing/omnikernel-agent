import React, { useState } from 'react';
import { Dna, Lock, X } from 'lucide-react';
import type { GeneDefinition } from '../../../src/types';
import { getCapabilityCopy, useI18n } from '../lib/i18n';

export interface GeneMatrixDrawerProps {
  open: boolean;
  genes: GeneDefinition[];
  onToggleGene: (id: string, enabled: boolean) => Promise<void>;
  onClose: () => void;
}

export const GeneMatrixDrawer: React.FC<GeneMatrixDrawerProps> = ({
  open,
  genes,
  onToggleGene,
  onClose,
}) => {
  const { locale, t } = useI18n();
  const [filterCat, setFilterCat] = useState<string>('all');
  const [busyId, setBusyId] = useState<string | null>(null);

  if (!open) return null;

  const categories = ['all', ...Array.from(new Set(genes.map((g) => g.category)))];
  const visible =
    filterCat === 'all' ? genes : genes.filter((g) => g.category === filterCat);

  const getCategoryLabel = (cat: string): string => {
    switch (cat) {
      case 'all':
        return `${t.capabilities.catAll} (${genes.length})`;
      case 'kernel':
        return t.capabilities.catKernel;
      case 'workflow':
        return t.capabilities.catWorkflow;
      case 'safety':
        return t.capabilities.catSafety;
      case 'routing':
        return t.capabilities.catRouting;
      case 'visual':
        return t.capabilities.catVisual;
      case 'ecosystem':
        return t.capabilities.catEcosystem;
      default:
        return cat;
    }
  };

  const handleToggle = async (gene: GeneDefinition) => {
    if (gene.locked) return;
    setBusyId(gene.id);
    try {
      await onToggleGene(gene.id, !gene.enabled);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[color-mix(in_srgb,var(--bg-canvas)_72%,transparent)] backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label={t.capabilities.title}
    >
      <div className="w-full max-w-2xl h-full bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] text-[var(--fg-primary)] shadow-2xl flex flex-col overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <Dna className="w-4 h-4 text-[var(--status-info)] shrink-0" strokeWidth={1.5} />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold truncate">{t.capabilities.title}</h2>
              <p className="text-[11px] text-[var(--fg-muted)] mt-0.5">
                {t.capabilities.subtitle}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.common.close}
            className="p-1.5 rounded-[var(--radius-sm)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] hover:bg-[var(--bg-surface)] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Category Filter */}
        <div className="px-5 py-2.5 border-b border-[var(--border-subtle)] flex flex-wrap gap-1.5 bg-[var(--bg-canvas)]">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setFilterCat(cat)}
              className={`px-2.5 py-1 rounded-full text-xs border cursor-pointer transition-colors ${
                filterCat === cat
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-muted)] hover:text-[var(--fg-primary)]'
              }`}
            >
              {getCategoryLabel(cat)}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-5 grid grid-cols-1 min-[600px]:grid-cols-2 gap-3.5 content-start">
          {visible.map((gene) => {
            const copy = getCapabilityCopy(gene, locale);
            const isCore = Boolean(gene.locked) || gene.kind === 'core';
            const isRuntime = !isCore && gene.kind === 'runtime';
            return (
              <div
                key={gene.id}
                className={`p-3.5 rounded-[var(--radius-md)] border flex flex-col justify-between gap-2.5 transition-colors ${
                  gene.enabled
                    ? 'border-[var(--accent)] bg-[var(--bg-canvas)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] opacity-85'
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[var(--fg-primary)] truncate">
                        {copy.name}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                        <span className="px-1.5 py-0.5 rounded-[4px] text-[10px] font-medium bg-[var(--accent-soft)] text-[var(--accent)]">
                          {getCategoryLabel(gene.category)}
                        </span>
                        {isCore ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[4px] text-[10px] font-medium bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)]">
                            <Lock className="w-2.5 h-2.5" strokeWidth={1.5} />
                            <span>{t.capabilities.coreGuardBadge}</span>
                          </span>
                        ) : isRuntime ? (
                          <span className="px-1.5 py-0.5 rounded-[4px] text-[10px] font-medium bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--fg-muted)]">
                            {t.capabilities.runtimeBadge}
                          </span>
                        ) : (
                          <span className="px-1.5 py-0.5 rounded-[4px] text-[10px] font-medium bg-[color-mix(in_srgb,var(--status-ok)_14%,transparent)] text-[var(--status-ok)]">
                            {t.capabilities.lazyToolBadge}
                          </span>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={gene.enabled}
                      aria-label={copy.name}
                      disabled={Boolean(gene.locked) || busyId === gene.id}
                      onClick={() => void handleToggle(gene)}
                      className={`w-9 h-5 rounded-full transition-colors p-0.5 shrink-0 ${
                        gene.enabled ? 'bg-[var(--accent)]' : 'bg-[var(--border-subtle)]'
                      } ${gene.locked ? 'opacity-65 cursor-not-allowed' : 'cursor-pointer'}`}
                    >
                      <span
                        className={`block w-4 h-4 rounded-full bg-[var(--accent-fg)] transition-transform ${
                          gene.enabled ? 'translate-x-4' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>

                  <p className="text-xs text-[var(--fg-muted)] leading-relaxed">
                    {copy.description}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
