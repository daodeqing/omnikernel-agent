import type { GatewayEndpoint } from '../../../src/types';
import { supportsSpeed, type RequestSpeed } from '../../../src/inference-speed';
import { Choice, SettingRow, useText } from './SettingRow';

export function SpeedSetting({ value, onChange, gateway, model }: {
  value?: RequestSpeed; onChange: (s: RequestSpeed) => void; gateway?: GatewayEndpoint; model: string;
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
  return <>
    <SettingRow title={label} help={eligible
      ? l('标准会请求常规费率。快速可能额外收费，需服务商支持。','Standard requests normal processing. Fast may cost more and requires provider support.')
      : l('标准适用于兼容的 OpenAI 接口。选择支持速度设置的默认聊天模型后可配置快速模式。','Standard targets compatible OpenAI APIs. Select a compatible default chat model to configure Fast.')}>
      <Choice title={label} pref="speed" value={value?.mode ?? 'auto'} onChange={choose} options={options} />
    </SettingRow>
    {current && <SettingRow title={l('快速模式价格','Fast mode rates')} stack
      help={l('仅限以下服务商和模型，包括使用它的子任务。请填写每百万 Token 美元单价。缓存留空按输入价，最终以服务商账单为准。','Only this provider and model, including subtasks that use them. USD per million tokens. Blank cache uses input rate. Actual charges depend on the provider.')}>
      <strong>{current.gatewayId} / {current.modelId}</strong>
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
