import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { type CustomPricingMap, parseCustomPricing, standardRate } from '../../../src/model-pricing';
import { useI18n } from '../lib/i18n';

interface PriceDraft { model: string; input: string; output: string; cache: string }

export function priceDrafts(prices?: CustomPricingMap): PriceDraft[] {
  return Object.entries(prices ?? {}).map(([model, p]) => ({
    model, input: String(p.inputUsdPerMillion), output: String(p.outputUsdPerMillion),
    cache: p.cachedInputUsdPerMillion === undefined ? '' : String(p.cachedInputUsdPerMillion),
  }));
}

export function readPrices(rows: PriceDraft[]): CustomPricingMap {
  const entries = rows.map((row) => [row.model.trim(), {
    input: row.input, output: row.output, cachedInput: row.cache.trim() || undefined,
  }] as const);
  const values = Object.fromEntries(entries);
  if (Object.keys(values).length !== rows.length) throw new Error('Duplicate model ID');
  return parseCustomPricing(values);
}

const field = 'block mt-1 w-full min-w-0 px-2 py-1.5 rounded-[var(--radius-sm)] bg-[var(--bg-surface)] text-[var(--fg-primary)] border border-[var(--border-subtle)] focus:outline-none focus:border-[var(--accent)]';

export function ModelPrices({ rows, selectedModel, models, onChange, expanded }: {
  rows: PriceDraft[];
  selectedModel: string;
  models: string[];
  onChange: (rows: PriceDraft[]) => void;
  expanded: boolean;
}) {
  const { locale } = useI18n();
  const txt = (zh: string, en: string) => locale === 'en' ? en : zh;
  const rate = standardRate(selectedModel);
  const overrides = rows.some((row) => row.model.trim() === selectedModel);
  const update = (i: number, key: keyof PriceDraft, value: string) =>
    onChange(rows.map((row, j) => j === i ? { ...row, [key]: value } : row));
  return (
    <details open={expanded || undefined} data-testid="pricing-editor"
      className="min-w-0 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] rounded-[var(--radius-md)] p-3 text-xs">
      <summary className="cursor-pointer font-medium">
        {txt('自定义模型价格', 'Custom model prices')} · {rows.length}
      </summary>
      <div className="mt-3 space-y-3">
        <p className="leading-relaxed text-[11px] text-[var(--fg-muted)]">
          {txt('每百万 Token 的美元价格。同名模型跨网关共用。缓存价留空时按输入价，填 0 表示免费。移除后恢复内置估价，严格模式会拦截未知价格。',
            'USD per million tokens. Exact model IDs apply across gateways. Blank cache uses input price. Zero means free. Remove to restore built-in estimates. Strict mode blocks unknown prices.')}
        </p>
        {selectedModel && <p className="break-all" data-testid="price-source">
          {selectedModel} · {overrides ? txt('采用自定义价格', 'Custom price') : rate
            ? txt('内置输入 / 输出 / 缓存', 'Built-in input / output / cache') + ' $' + rate.join(' / $')
            : selectedModel.startsWith('omnikernel-playground') ? txt('演示模式', 'Demo')
            : txt('没有内置价格', 'No built-in price')}
        </p>}
        <datalist id="price-models">{models.map((id) => <option key={id} value={id} />)}</datalist>
        {rows.map((row, i) => (
          <fieldset key={i} data-price-row={i} className="min-w-0 grid grid-cols-3 min-[800px]:grid-cols-[2fr_1fr_1fr_1fr_auto] gap-2 items-end">
            <label className="min-w-0 col-span-2 min-[800px]:col-span-1">
              {txt('完整模型 ID', 'Exact model ID')}
              <input className={field} data-price="model" list="price-models" value={row.model} maxLength={512}
                onChange={(e) => update(i, 'model', e.target.value)} />
            </label>
            {(['input', 'output', 'cache'] as const).map((key) => (
              <label key={key} className="min-w-0">
                {key === 'input' ? txt('输入', 'Input') : key === 'output' ? txt('输出', 'Output') : txt('缓存输入', 'Cached input')}
                <input className={field + ' tabular-nums'} type="number" min="0" step="any" value={row[key]} data-price={key}
                  placeholder={key === 'cache' ? row.input : undefined} onChange={(e) => update(i, key, e.target.value)} />
              </label>
            ))}
            <button type="button" data-price="delete" aria-label={txt('移除价格', 'Remove price') + ' ' + row.model}
              className="p-2 max-[799px]:col-start-3 max-[799px]:row-start-1 justify-self-end text-[var(--fg-muted)] hover:text-[var(--status-danger)] cursor-pointer"
              onClick={() => onChange(rows.filter((_, j) => j !== i))}>
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </fieldset>
        ))}
        <button type="button" data-testid="price-add" className="flex gap-1.5 items-center text-[var(--accent)] cursor-pointer"
          onClick={() => onChange([...rows, { model: overrides ? '' : selectedModel, input: '', output: '', cache: '' }])}>
          <Plus className="w-3.5 h-3.5" />{txt('添加模型价格', 'Add model price')}
        </button>
      </div>
    </details>
  );
}
