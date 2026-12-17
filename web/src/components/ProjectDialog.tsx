import { useEffect, useRef, useState } from 'react';
import { ChevronUp, Folder, FolderOpen, FolderPlus, X } from 'lucide-react';
import type { SpaceRecord } from '../../../src/types';
import { useKeyPasteGuard } from '../hooks/useKeyPasteGuard';
import { useI18n } from '../lib/i18n';
import { api } from '../lib/api';

function shortenPath(raw: string): string {
  const normalized = raw.trim().replace(/\\/g, '/');
  const homeShort = normalized.replace(/^(?:[A-Za-z]:)?\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
  if (homeShort.length <= 38) return homeShort;
  const parts = homeShort.split('/').filter(Boolean);
  return parts.length <= 2 ? homeShort : `${parts[0] === '~' ? '~/' : '…/'}${parts.slice(-2).join('/')}`;
}

export function DirectoryField({ value, onChange, placeholder, label }: {
  value: string; onChange: (value: string) => void; placeholder: string; label: string;
}) {
  const en = useI18n().locale === 'en';
  const [listing, setListing] = useState<Awaited<ReturnType<typeof api.folders>>>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function browse(directory: string) {
    setError('');
    setBusy(true);
    try { setListing(await api.folders(directory)); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  return <div className="directory-field">
    <div>
      <input type="text" aria-label={label} maxLength={2048} placeholder={placeholder} value={value}
        onKeyDown={e => { if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault(); }}
        onChange={e => { onChange(e.target.value); setListing(undefined); setError(''); }} />
      <button type="button" className="desk-button" disabled={busy}
        onClick={() => listing ? setListing(undefined) : void browse(value.trim())}>
        <FolderOpen size={16} />{listing ? (en ? 'Close' : '关闭') : (en ? 'Browse' : '浏览')}
      </button>
    </div>
    {listing && <section className="folder-list">
      <div><button type="button" disabled={!listing.parent || busy} className="desk-button"
        aria-label={en ? 'Up one level' : '上一级'} onClick={() => void browse(listing.parent)}><ChevronUp size={16} /></button>
        <span dir="auto">{listing.folder}</span></div>
      <div className="folder-options">{listing.children.map(child => <button key={child.path} type="button"
        disabled={busy} onClick={() => void browse(child.path)}><Folder size={15}/>{child.name}</button>)}
        {!listing.children.length && <small>{en ? 'No subfolders' : '没有子文件夹'}</small>}
      </div>
      <button type="button" className="desk-button" disabled={busy} onClick={() => { onChange(listing.folder); setListing(undefined); }}>
        {en ? 'Choose this folder' : '选择此文件夹'}
      </button>
    </section>}
    {error && <small role="alert">{error}</small>}
  </div>;
}

export type ProjectDraft = { name: string; workspacePath: string; instructions: string };
export function ProjectDialog({ spaces, close, create, select, showList, blockKeyPaste }: {
  blockKeyPaste?: boolean;
  spaces: SpaceRecord[]; close: () => void; create: (draft: ProjectDraft) => Promise<void>;
  select: (id: string) => void; showList: boolean;
}) {
  const { locale } = useI18n();
  const l = (zh: string, en: string) => locale === 'en' ? en : zh;
  const paste = useKeyPasteGuard(!!blockKeyPaste);
  const ref = useRef<HTMLDialogElement>(null);
  const [listing, setListing] = useState(showList);
  const [draft, setDraft] = useState({ name: '', workspacePath: '', instructions: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { const dialog = ref.current!; dialog.showModal(); return () => dialog.close(); }, []);
  return <dialog className="project-dialog" ref={ref} aria-labelledby="project-title"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <header><FolderPlus size={22} /><h2 id="project-title">{listing ? l('项目','Projects') : l('新建项目','New project')}</h2>
      <button type="button" aria-label={l('关闭','Close')} disabled={busy} onClick={close}><X size={18} /></button>
    </header>
    {listing ? <div className="project-picker">
      <button type="button" onClick={() => setListing(false)}><FolderPlus size={17}/>{l('新建项目','New project')}</button>
      {spaces.map(space => <button key={space.id} type="button" title={space.workspace_path} onClick={() => { select(space.id); close(); }}>
        <Folder size={17}/><span>{space.id.startsWith('loose-') ? l('项目外 · ','Chats · ') : ''}{space.name}<small>{shortenPath(space.workspace_path)}</small></span>
      </button>)}
    </div> : <form onSubmit={async event => {
      event.preventDefault();
      if (busy || !draft.name.trim()) return;
      setBusy(true); setError('');
      try { await create(draft); close(); }
      catch (err) { setError((err as Error).message); setBusy(false); }
    }}>
      <label>{l('项目名称','Project name')}
        <input data-testid="project-name" required autoFocus maxLength={100} value={draft.name}
          onKeyDown={e => { if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault(); }}
          onChange={e => setDraft({ ...draft, name: e.target.value })} placeholder={l('项目名称','Project name')} />
      </label>
      <div>{l('项目文件夹','Project folder')}
        <DirectoryField label={l('项目文件夹','Project folder')} value={draft.workspacePath}
          onChange={workspacePath => setDraft({ ...draft, workspacePath })}
          placeholder={l('默认新建','Auto folder')} />
      </div>
      <label>{l('项目指令','Instructions')}
        <textarea data-testid="project-instructions" rows={3} maxLength={1500} value={draft.instructions}
          placeholder={l('项目指令','Instructions')}
          onPaste={paste.prevent} onChange={e => { paste.clear(); setDraft({ ...draft, instructions: e.target.value }); }} />
          {paste.notice && <small role="alert">{paste.notice}</small>}
      </label>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" className="desk-button" disabled={busy} onClick={close}>{l('取消','Cancel')}</button>
        <button type="submit" className="desk-button primary" disabled={busy || !draft.name.trim()}>{l('创建项目','Create project')}</button>
      </footer>
    </form>}
  </dialog>;
}
