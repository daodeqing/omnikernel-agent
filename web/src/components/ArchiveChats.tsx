import { useState } from 'react';
import { Archive, RotateCcw } from 'lucide-react';
import { api } from '../lib/api';
import { Choice, SettingRow, useText } from './SettingRow';

type Preview = Awaited<ReturnType<typeof api.previewArchive>>;
type Receipt = Awaited<ReturnType<typeof api.changeArchive>>;
const limit = 500;

export function ArchiveChats({ activeId, refresh }: { activeId: string; refresh: () => Promise<void> }) {
  const l = useText();
  const [preview, setPreview] = useState<Preview>();
  const [receipt, setReceipt] = useState<Receipt>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [scope, setScope] = useState('');
  const [checked, setChecked] = useState<string[]>([]);
  const candidates = preview?.candidates ?? [];
  const projects = new Map(candidates.map(c => [c.spaceId, c.spaceId.startsWith('loose-') ?
    l('独立聊天','Standalone chats') + ' · ' + c.project : c.project]));
  const shown = candidates.filter(c => !scope || c.spaceId === scope);
  const selected = shown.filter(c => checked.includes(c.id));
  const all = selected.length > 0 && selected.length === shown.length;
  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try { await work(); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  };
  function choose(space: string) {
    setScope(space); setChecked([]); setError('');
  }
  return <div>
    <h3>{l('归档聊天','Archive chats')}</h3>
    <SettingRow title={l('归档所有聊天','Archive all chats')}
      help={l('保留内容与项目，可随时在“已归档的聊天”恢复；跳过当前、置顶与运行中聊天。',
        'Reversible from Archived chats; skips current, pinned, and active chats.')}>
      <button className="desk-button" type="button" disabled={busy} data-testid="archive-preview" onClick={() => void run(async () => {
        const available = await api.previewArchive(activeId);
        choose(''); setPreview(available);
      })}><Archive size={15}/>{preview ? l('刷新清单','Refresh list') : l('预览','Preview')}</button>
    </SettingRow>
    {receipt && <SettingRow title={l('已归档 ','Archived ') + receipt.changed.length + l(' 条聊天',' chats')}
      help={l('离开后可在“已归档的聊天”逐条恢复。','Restore anytime in Archived chats.')}>
      <button type="button" className="desk-button" disabled={busy} data-testid="archive-undo" onClick={() => void run(async () => {
        await api.changeArchive(activeId, receipt.changed, receipt.archivedAt);
        setReceipt(undefined); setPreview(undefined); choose('');
        setNotice(l('已撤销归档','Batch restored'));
        await refresh();
      })}><RotateCcw size={14}/>{l('撤销本次归档','Undo batch')}</button>
    </SettingRow>}
    {preview && <fieldset disabled={busy} data-testid="archive-list" className="archive-picker">
      <legend>
        {candidates.length > 0 ? l('可归档 ','Eligible ') + candidates.length : l('无可归档聊天','No eligible chats')}
        {preview.skipped > 0 ? ' · ' + l('已跳过 ','Skipped ') + preview.skipped : ''}
      </legend>
      {candidates.length > 0 && <>
        <SettingRow title={l('项目','Project')}>
          <Choice title={l('选择归档范围','Archive scope')} testId="archive-project" onChange={choose} value={scope}
            options={[[ '',l('所有项目','All projects') ], ...projects.entries()]}/>
        </SettingRow>
        <label><input type="checkbox" data-testid="archive-all" checked={all} disabled={shown.length > limit}
          onChange={e => setChecked(e.target.checked ? shown.map(c => c.id) : [])}/>
          <strong>{l('全选','Select all')}{selected.length > 0 ? ` (${selected.length}/${shown.length})` : ''}</strong>
        </label>
        {shown.length > limit && <p>{l('单次最多选 500 条','Max 500 per batch')}</p>}
        <div className="archive-candidates">
          {shown.map(c => <label key={c.id}>
            <input type="checkbox" data-archive-id={c.id} checked={checked.includes(c.id)} disabled={checked.length >= limit && !checked.includes(c.id)}
              onChange={e => setChecked(e.target.checked ? [...checked,c.id] : checked.filter(id => id !== c.id))}/>
            <span>{c.title}<small>{projects.get(c.spaceId)} · {new Date(c.updatedAt).toLocaleDateString()}</small></span>
          </label>)}
        </div>
      </>}
      <div className="flex flex-wrap gap-2">
        <button className="desk-button" type="button" data-testid="archive-cancel" onClick={() => { setPreview(undefined); choose(''); }}>{l('取消','Cancel')}</button>
        {candidates.length > 0 && <button className="desk-button primary" type="button" disabled={!selected.length} data-testid="archive-confirm"
          onClick={() => void run(async () => {
            const batch = await api.changeArchive(activeId, selected);
            setReceipt(batch); setPreview(undefined); choose('');
            await refresh();
          })}>{l('确认归档','Confirm archive')}{selected.length > 0 ? ` (${selected.length})` : ''}</button>}
      </div>
    </fieldset>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
