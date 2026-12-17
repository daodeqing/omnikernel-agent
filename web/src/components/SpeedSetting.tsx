import type { GatewayEndpoint } from '../../../src/types';
import { supportsSpeed, type RequestSpeed } from '../../../src/inference-speed';
import { Choice, SettingRow, useText } from './SettingRow';

export function SpeedSetting({ value, onChange, gateway, gateways, model }: {
  value?: RequestSpeed; onChange: (s: RequestSpeed) => void; gateway?: GatewayEndpoint; gateways?: GatewayEndpoint[]; model: string;
}) {
  const l = useText();
  const current = value?.mode === 'fast' ? value : null;
  const eligible = supportsSpeed(gateway, model);
  const label = l('速度','Speed');
  const options: [string,string][] = [['auto',l('服务商默认','Provider default')],['default',l('标准','Standard')]];
  if (eligible || current) options.push(['fast',l('快速','Fast')]);
  const choose = (mode: string) => {
    if (mode !== 'fast') { onChange({ mode: mode === 'default' ? 'default' : 'auto' }); return; }
    if (!gateway || !eligible) return;
    onChange({ mode, gatewayId: gateway.id, modelId: model, price:{ inputUsdPerMillion: 0, outputUsdPerMillion: 0 } });
  };
  const currentGatewayName = current
    ? gateways?.find(g => g.id === current.gatewayId)?.name
      ?? (gateway?.id === current.gatewayId ? gateway.name : current.gatewayId.slice(0, 14))
    : '';
  return <>
    <SettingRow title={label} help={eligible ? l('快速模式可能额外计费。','Fast mode may cost more.') : undefined}>
      <Choice title={label} pref="speed" value={value?.mode ?? 'auto'} onChange={choose} options={options} />
    </SettingRow>
    {current && <SettingRow title={l('快速模式价格','Fast mode rates')} stack
      help={l('美元 / 百万 Token，以服务商账单为准。','USD / 1M tokens; provider billing applies.')}>
      <strong title={current.gatewayId}>{currentGatewayName} / {current.modelId}</strong>
      {eligible && (current.gatewayId !== gateway?.id || current.modelId !== model) &&
        <button type="button" className="desk-button" onClick={() => choose('fast')}>{l('改用当前默认模型','Use current default model')}</button>}
      <div className="speed-prices" key={current.gatewayId + '/' + current.modelId}>
        {(['inputUsdPerMillion','outputUsdPerMillion','cachedInputUsdPerMillion'] as const).map((field,i) =>
          <label key={field}>{[l('输入','Input'),l('输出','Output'),l('缓存输入','Cached input')][i]}
            <input type="number" min={i === 2 ? '0' : '0.000001'} step="0.000001" data-fast-price={i} required={i < 2}
              defaultValue={i === 2 ? current.price[field] ?? '' : current.price[field] || ''}
              onChange={e => onChange({ ...current, price: { ...current.price,
                [field]: i === 2 && !e.target.value ? undefined : Number(e.target.value) } })} />
          </label>)}
      </div>
    </SettingRow>}
  </>;
}
