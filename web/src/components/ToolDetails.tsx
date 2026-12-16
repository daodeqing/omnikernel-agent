import { useEffect, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { GeneDefinition, ModelRoutingConfig } from '../../../src/types';
import { api } from '../lib/api';
import { licenses } from '../lib/licenses';
import { SettingRow, useText } from './SettingRow';
import { usePageNames, type DetailPage, type ToolPage } from './SettingsNavigation';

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
      <p>{l('应用、聊天界面、后台服务和浏览器组件的 JavaScript 依赖声明。','Notices for the app and JavaScript packages in the UI, daemon and browser runtime.')}</p>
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
  const [rows, setRows] = useState<string[][]>([]);
  const [status, setStatus] = useState('');
  const gene = page === 'browser' ? 'controlled_browser' : page === 'computer' ? 'live_pilot' : page === 'skills' ? 'skills_registry' : '';
  const enabled = genes.some(g => g.id === gene && g.enabled);
  useEffect(() => {
    let live = true;
    const refresh = async () => {
      if (page === 'diff' || page === 'review') {
        const diff = await api.getSessionGitDiff(sessionId);
        if (live) setStatus(diff.isGitRepo ? (diff.branch || 'Git') + ' · +' + diff.totalAdditions + ' / −' + diff.totalDeletions
          : l('当前目录不是 Git 仓库。','This folder is not a Git repository.'));
        return diff.files.map(file => [file.filePath, '+' + file.additions + ' / −' + file.deletions]);
      }
      if (page === 'extensions') return (await api.listExtensions()).map(e => [e.name, e.enabled ? l('已启用','Enabled') : l('关闭','Off')]);
      if (page === 'worktrees') return (await api.listWorktrees()).map(w => [w.branchName, w.worktreePath]);
      if (page === 'hooks') return (await api.listHooks()).map(h => [h.name, h.layer + ' · ' + (h.enabled ? l('已启用','Enabled') : l('关闭','Off'))]);
      return [];
    };
    void refresh().then(items => { if (live) setRows(items); }).catch(err => { if (live) setStatus(err.message); });
    return () => { live = false; };
  }, [page,sessionId]);
  const details = {
    extensions: l('只加载你信任的本地插件。重新加载会执行插件代码。','Use trusted local plugins only. Reload runs plugin code.'),
    worktrees: l('创建、绑定或清理独立工作区。','Create, attach or clean up isolated worktrees.'),
    hooks: l('管理工具使用前后和轮次结束时触发的操作。','Manage actions before and after tool use and at the end of a turn.'),
    computer: l('仅支持 Windows 上手动选中的单个窗口。打开面板不会自动授权。','Only the window you choose on Windows. Opening the panel does not grant access.'),
    browser: l('使用独立浏览器。首次访问网站需要确认。','Uses a separate browser. Approve a site before visiting it.'),
    skills: l('检查技能来源。未信任的技能不会自动运行。','Inspect the source before trusting a skill.'),
    review: l('打开变更面板后手动发起审查。使用模型可能产生费用。','Start review from the changes pane. Model usage may cost money.'),
    diff: l('在变更面板中对比文件和检查点。','Compare files and checkpoints in the changes pane.'),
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
      {!gene && !status && !rows.length && <p>{l('暂无记录。','No entries.')}</p>}
      {rows.map(([name, detail],i) => <SettingRow key={i} title={name}><span>{detail}</span></SettingRow>)}
    </div>
  </section>;
}
