// Standard text rates per million tokens (input, output, cache), 2026-12-16.
// Exact IDs and dated snapshots only. Unknown providers require manual rates in strict mode.
const textRates = new Map<string, [number, number, number]>([
  ['gpt-6.3-astra', [8, 40, 0.4]],
  ['gpt-6.2-sol', [2, 10, 0.1]],
  ['gpt-6.1-terra', [1, 5, 0.05]],
  ['gpt-6-luna', [0.1, 0.5, 0.01]],
  ['gpt-5.5', [5, 30, 0.5]],
  ['gpt-5.4', [2.5, 15, 0.25]],
  ['gpt-5.4-mini', [0.75, 4.5, 0.075]],
  ['gpt-5.4-nano', [0.2, 1.25, 0.02]],
  ['gpt-5', [1.25, 10, 0.125]],
  ['gpt-5-mini', [0.25, 2, 0.025]],
  ['gpt-5-nano', [0.05, 0.4, 0.005]],
  ['gpt-4o-mini', [0.15, 0.6, 0.075]],
]);

export type CustomPricingMap = Record<
  string,
  { inputUsdPerMillion: number; outputUsdPerMillion: number; cachedInputUsdPerMillion?: number }
>;

export function standardRate(id: string) {
  return textRates.get(id.trim().toLowerCase().replace(/-\d{4}-\d{2}-\d{2}$/, ''));
}

// Keep the API and the desktop form in sync. Empty input must not turn into a
// zero rate, which would let unpriced models pass a strict budget check.
export function parseCustomPricing(value: unknown): CustomPricingMap {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected model prices.');
  const result: CustomPricingMap = Object.create(null);
  const amount = (v: unknown): number => {
    if (typeof v !== 'number' && (typeof v !== 'string' || !v.trim())) throw new Error('Missing model price.');
    const price = Number(v);
    const micro = Math.round(price * 1_000_000);
    if (!Number.isSafeInteger(micro) || price < 0 || micro / 1_000_000 !== price) {
      throw new Error('Use a non-negative price with at most six decimal places.');
    }
    return price;
  };
  for (const [name, entry] of Object.entries(value)) {
    const id = name.trim();
    if (!id || id.length > 512 || /[\u0000-\u001f]/.test(id) || Object.hasOwn(result, id) ||
        !entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Invalid or duplicate model price.');
    const record = entry as Record<string, unknown>;
    const cached = record.cachedInputUsdPerMillion ?? record.cachedInput;
    result[id] = {
      inputUsdPerMillion: amount(record.inputUsdPerMillion ?? record.input),
      outputUsdPerMillion: amount(record.outputUsdPerMillion ?? record.output),
      ...(cached !== undefined ? { cachedInputUsdPerMillion: amount(cached) } : {}),
    };
  }
  return result;
}
