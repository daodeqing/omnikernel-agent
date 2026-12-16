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
      help={l('先预览再选择。跳过当前、置顶、运行中、待审批、已排队及有活动计划的聊天。归档保留正文和项目，可随时在“已归档的聊天”中恢复。',
        'Preview before choosing. Skips the current chat, pins, running or queued tasks, pending approvals and active schedules. Restore chats from Archived chats.')}>
      <button className="desk-button" type="button" disabled={busy} data-testid="archive-preview" onClick={() => void run(async () => {
        const available = await api.previewArchive(activeId);
        choose(''); setPreview(available);
      })}><Archive size={15}/>{preview ? l('刷新清单','Refresh list') : l('预览','Preview')}</button>
    </SettingRow>
    {receipt && <SettingRow title={l('已归档 ','Archived ') + receipt.changed.length + l(' 条聊天',' chats')}
      help={l('离开本页或再次归档后，可在“已归档的聊天”中逐条恢复。','After leaving this page or archiving again, restore individual chats from Archived chats.')}>
      <button type="button" className="desk-button" disabled={busy} data-testid="archive-undo" onClick={() => void run(async () => {
        await api.changeArchive(activeId, receipt.changed, receipt.archivedAt);
        setReceipt(undefined); setPreview(undefined); choose('');
        setNotice(l('已撤销本次归档。','Restored this batch.'));
        await refresh();
      })}><RotateCcw size={14}/>{l('撤销本次归档','Undo batch')}</button>
    </SettingRow>}
    {preview && <fieldset disabled={busy} data-testid="archive-list" className="archive-picker">
      <legend>{l('可归档 ','Eligible ')}{candidates.length}　{l('已跳过 ','Skipped ')}{preview.skipped}</legend>
      {candidates.length > 0 && <>
        <SettingRow title={l('项目','Project')}>
          <Choice title={l('选择归档范围','Archive scope')} testId="archive-project" onChange={choose} value={scope}
            options={[[ '',l('所有项目','All projects') ], ...projects.entries()]}/>
        </SettingRow>
        <label><input type="checkbox" data-testid="archive-all" checked={all} disabled={shown.length > limit}
          onChange={e => setChecked(e.target.checked ? shown.map(c => c.id) : [])}/>
          <strong>{l('全选','Select all')} ({selected.length}/{shown.length})</strong>
        </label>
        {shown.length > limit && <p>{l('每次最多选择 500 条，请按项目或逐条选择。','Select up to 500 chats at a time. Filter by project or pick individual chats.')}</p>}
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
          })}>{l('确认归档','Confirm archive')} ({selected.length})</button>}
      </div>
    </fieldset>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
