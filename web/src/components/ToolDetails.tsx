import { useEffect, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { GeneDefinition, ModelRoutingConfig } from '../../../src/types';
import { api } from '../lib/api';
import { licenses } from '../lib/licenses';
import { SettingRow, useText } from './SettingRow';
import { usePageNames, type DetailPage, type ToolPage } from './SettingsNavigation';

function shortenPath(raw: string): string {
  const normalized = raw.trim().replace(/\\/g, '/');
  const homeShort = normalized.replace(/^(?:[A-Za-z]:)?\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
  if (homeShort.length <= 36) return homeShort;
  const parts = homeShort.split('/').filter(Boolean);
  return parts.length <= 2 ? homeShort : `${parts[0] === '~' ? '~/' : '…/'}${parts.slice(-2).join('/')}`;
}

export function AboutPage() {
  const l = useText();
  return <section className="setting-groups" data-settings-panel="about">
    <div>
      <h3>OmniKernel Agent</h3>
      <SettingRow title={l('当前版本','Version')}><span data-testid="app-version">{licenses[0].version}</span></SettingRow>
      <SettingRow title={l('遥测','Telemetry')}><span>{l('关闭','Off')}</span></SettingRow>
    </div>
    <div>
      <h3>{l('开源许可证','Open source licenses')}</h3>
      {licenses.map(entry => <details key={entry.name}>
        <summary>{entry.name} · {entry.version}</summary>
        <pre>{entry.license}</pre>
      </details>)}
    </div>
  </section>;
}

export function isToolPage(page: DetailPage): page is ToolPage {
  return ['computer','browser','skills','worktrees','diff','review','extensions','hooks'].includes(page);
}

export function ToolDetails({ page, routing, sessionId, genes, disabled, launch, selectModel }: {
  page: ToolPage; routing: ModelRoutingConfig; sessionId: string; genes: GeneDefinition[]; disabled: boolean;
  launch: (event: React.MouseEvent<HTMLButtonElement>) => void; selectModel: () => void;
}) {
  const l = useText();
  const names = usePageNames();
  const [rows, setRows] = useState<Array<[string, string, string?]>>([]);
  const [status, setStatus] = useState('');
  const gene = page === 'browser' ? 'controlled_browser' : page === 'computer' ? 'live_pilot' : page === 'skills' ? 'skills_registry' : '';
  const enabled = genes.some(g => g.id === gene && g.enabled);
  useEffect(() => {
    let live = true;
    const refresh = async (): Promise<Array<[string, string, string?]>> => {
      if (page === 'diff' || page === 'review') {
        const diff = await api.getSessionGitDiff(sessionId);
        if (live) setStatus(diff.isGitRepo ? (diff.branch || 'Git') + ' · +' + diff.totalAdditions + ' / −' + diff.totalDeletions
          : l('当前目录不是 Git 仓库。','This folder is not a Git repository.'));
        return diff.files.map(file => [file.filePath, '+' + file.additions + ' / −' + file.deletions]);
      }
      if (page === 'extensions') return (await api.listExtensions()).map(e => [e.name, e.enabled ? l('已启用','Enabled') : l('关闭','Off')]);
      if (page === 'worktrees') return (await api.listWorktrees()).map(w => [w.branchName, shortenPath(w.worktreePath), w.worktreePath]);
      if (page === 'hooks') return (await api.listHooks()).map(h => [h.name, h.layer + ' · ' + (h.enabled ? l('已启用','Enabled') : l('关闭','Off'))]);
      return [];
    };
    void refresh().then(items => { if (live) setRows(items); }).catch(err => { if (live) setStatus(err.message); });
    return () => { live = false; };
  }, [page,sessionId]);
  const details: Partial<Record<ToolPage, string>> = {
    extensions: l('重载会执行本地插件代码', 'Reload runs local plugin code'),
    computer: l('仅限手动选中的单个窗口', 'Manual single-window access only'),
    browser: l('独立浏览器，首次访问需确认', 'Isolated browser; approve sites first'),
    skills: l('未信任技能不会自动运行', 'Untrusted skills never auto-run'),
    review: l('调用审查模型将产生费用', 'Uses review model (billed)'),
  };
  return <section className="setting-groups" data-settings-panel={page}>
    <div>
      {page === 'review' && <SettingRow title={l('审查模型','Review model')} help={routing.reviewer.modelId || l('未指定','Unassigned')}>
        <button type="button" className="desk-button" onClick={selectModel}>{l('选择模型','Choose model')}</button>
      </SettingRow>}
      <SettingRow title={names[page][0]} help={details[page]}>
        <button type="button" className="desk-button" data-testid={'manage-' + page} disabled={disabled} onClick={launch}>
          {gene && !enabled && page !== 'computer' ? l('保存、启用并打开','Save, enable and open') : l('保存并打开','Save and open')}
          <ArrowUpRight size={14}/>
        </button>
      </SettingRow>
      {gene && <p>{enabled ? l('已启用','Enabled') : l('尚未启用','Not enabled')}</p>}
      {status && <p role="status">{status}</p>}
      {!gene && !status && !rows.length && <p>{l('暂无','None')}</p>}
      {rows.map(([name, detail, fullTitle],i) => <SettingRow key={i} title={name}><span title={fullTitle}>{detail}</span></SettingRow>)}
    </div>
  </section>;
}
