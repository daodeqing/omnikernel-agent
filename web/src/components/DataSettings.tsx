import { useEffect, useState } from 'react';
import { Download, FileUp, RotateCcw, Trash2 } from 'lucide-react';
import type { BootstrapPayload, MemoryRecord, SessionInboxItem, SpaceRecord } from '../../../src/types';
import { computeAncestryChain } from '../hooks/useSessionStream';
import { api } from '../lib/api';
import { ArchiveChats } from './ArchiveChats';
import { Choice, SettingRow, useText } from './SettingRow';

export type DataPage = 'archived'|'storage'|'import'|'data'|'memory';
export interface LocalData {
  terminalFamily: BootstrapPayload['terminalFamily'];
  defaultFolder?: string;
  sessions: SessionInboxItem[];
  activeId: string;
  space?: SpaceRecord;
  refresh: () => Promise<void>;
}
type Line = { role: string; content: string };
type Transcript = { title: string; messages: Line[] };

function object(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
}

// Read only visible user/assistant text on the selected branch. Never deserialize
// tool metadata, developer messages, executable files, identities or instructions.
function parseChat(input: unknown): Transcript | undefined {
  const source = object(input);
  const messages: Line[] = [];
  const append = (role: unknown, content: unknown) => {
    if ((role === 'user' || role === 'assistant') && typeof content === 'string' && content.trim()) {
      messages.push({ role, content });
    }
  };
  if (Array.isArray(source.messages)) {
    for (const value of source.messages) {
      const row = object(value);
      append(row.role, row.content);
    }
  } else if (typeof source.current_node === 'string') {
    const nodes = object(source.mapping);
    const seen = new Set<string>();
    let cursor: unknown = source.current_node;
    while (typeof cursor === 'string' && !seen.has(cursor) && Object.hasOwn(nodes, cursor)) {
      seen.add(cursor);
      const node = object(nodes[cursor]);
      const row = object(node.message);
      const content = object(row.content);
      const parts = content.parts;
      if (content.content_type === 'text' && Array.isArray(parts) &&
        !object(row.metadata).is_visually_hidden_from_conversation && (!row.recipient || row.recipient === 'all')) {
        append(object(row.author).role, parts.filter(t => typeof t === 'string').join('\n'));
      }
      cursor = node.parent;
    }
    messages.reverse();
  }
  if (!messages.length) return;
  return { title: (typeof source.title === 'string' ? source.title.trim() : '').slice(0, 160) || 'Imported chat', messages };
}

export function DataSettings({ page, data }: { page: DataPage; data: LocalData }) {
  const l = useText();
  const [stats, setStats] = useState<Awaited<ReturnType<typeof api.desktopStorage>>>();
  const [memories, setMemories] = useState<MemoryRecord[]>([]);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [imports, setImports] = useState<Transcript[]>([]);
  const [selected, setSelected] = useState(0);
  const [chatId, setChatId] = useState(data.activeId);
  const spaceId = data.space?.id;
  const chosen = imports[selected];
  const archived = data.sessions.filter(chat => chat.archived_at && chat.title.toLowerCase().includes(search.trim().toLowerCase()));
  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError(''); setStatus('');
    try { await work(); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    let live = true;
    const fail = (err: Error) => { if (live) setError(err.message); };
    if (page === 'storage') void api.desktopStorage().then(value => { if (live) setStats(value); }).catch(fail);
    if (page === 'memory' && spaceId) void api.listMemories({ spaceId }).then(result => {
      if (live) setMemories(result.memories.filter(m => !['forgotten','superseded'].includes(m.status)));
    }).catch(fail);
    return () => { live = false; };
  }, [page, spaceId]);
  async function load(file: File) {
    setImports([]); setSelected(0); setConfirm('');
    if (file.size > 20 * 1024 * 1024) throw new Error(l('文件超过 20 MiB，请先拆分。','Split files larger than 20 MiB first.'));
    let raw: unknown;
    try { raw = JSON.parse(await file.text()); }
    catch { throw new Error(l('请选择有效的 JSON 文件。','Choose a valid JSON file.')); }
    const options = (Array.isArray(raw) ? raw : [raw]).map(parseChat).filter((x): x is Transcript => Boolean(x));
    if (!options.length) throw new Error(l('未找到可导入的纯文字聊天。','No text chats found.'));
    setImports(options);
  }
  async function download() {
    const chat = data.sessions.find(s => s.id === chatId);
    if (!chat) return;
    const tree = await api.getSessionTree(chatId);
    const messages = computeAncestryChain(tree.nodes, tree.activeLeafId)
      .filter(m => ['user','assistant'].includes(m.role) && m.content.trim()).map(({ role, content }) => ({ role, content }));
    if (!messages.length) throw new Error(l('当前分支没有可导出的文字消息。','No text messages in this branch.'));
    const blob = new Blob([JSON.stringify({ title: chat.title, messages }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.download = 'chat-' + new Date().toISOString().slice(0,10) + '.json';
    a.href = URL.createObjectURL(blob);
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
    setStatus(l('已请求下载，请在下载列表中确认。','Download requested. Check your downloads.'));
  }
  return <section className="setting-groups" data-settings-panel={page}>
    {page === 'storage' && stats && <div>
      <h3>{l('本机数据库','Local database')}</h3>
      <SettingRow title={l('数据库占用','Database size')} help={l('不含外部附件、浏览器缓存和项目文件。','Excludes attachments outside the database, browser cache and project files.')}>
        <span>{(stats.databaseBytes / 1024 / 1024).toFixed(2)} MiB</span>
      </SettingRow>
      <SettingRow title={l('聊天','Chats')}>{stats.chats}</SettingRow>
      <SettingRow title={l('已归档','Archived')}>{archived.length}</SettingRow>
      <SettingRow title={l('消息','Messages')}>{stats.messages}</SettingRow>
      <SettingRow title={l('文档','Documents')}>{stats.documents}</SettingRow>
      <SettingRow title={l('当前项目文件夹','Current project folder')} stack><code>{data.space?.workspace_path}</code></SettingRow>
    </div>}
    {page === 'archived' && <div>
      <input type="search" aria-label={l('搜索已归档的聊天','Search archived chats')} className="w-full" value={search}
        onChange={e => setSearch(e.target.value)} placeholder={l('搜索已归档的聊天','Search archived chats')}/>
      {!archived.length && <p>{l('没有匹配的已归档聊天。','No archived chats to show.')}</p>}
      {archived.map(chat => <SettingRow key={chat.id} title={chat.title} help={new Date(chat.archived_at!).toLocaleDateString()}>
        <button type="button" data-testid="restore-chat" className="desk-button" disabled={busy} onClick={() => void run(async () => {
          await api.updateSession(chat.id, { archived: false }); await data.refresh();
          setStatus(l('已恢复到原来的项目。','Restored to its original project.'));
        })}><RotateCcw size={14}/>{l('取消归档','Unarchive')}</button>
      </SettingRow>)}
    </div>}
    {page === 'memory' && spaceId && <div>
      <h3>{data.space?.name}</h3>
      <SettingRow title={l('项目记忆','Project memory')} help={l('由你编辑，模型按需读取。可在项目侧栏修改。','Edited in the sidebar and read on demand.') } stack>
        <p>{data.space?.memory_bank_md || l('暂无内容','No notes')}</p>
      </SettingRow>
      <h3>{l('长期记忆','Saved memories')}</h3>
      {!memories.length && <p>{l('当前项目没有已保存的长期记忆。','No saved memories in this project.')}</p>}
      {memories.map(m => <SettingRow title={m.title} key={m.memory_id} help={m.content}>
        {confirm === m.memory_id && <button type="button" onClick={() => setConfirm('')}>{l('取消','Cancel')}</button>}
        <button type="button" className="desk-button" disabled={busy} onClick={() => {
          if (confirm !== m.memory_id) { setConfirm(m.memory_id); return; }
          void run(async () => {
            const result = await api.forgetMemory(m.memory_id, spaceId, true);
            if (result.forgotten) setMemories(items => items.filter(item => item.memory_id !== m.memory_id));
            setConfirm('');
          });
        }}><Trash2 size={14}/>{confirm === m.memory_id ? l('确认忘记','Confirm') : l('忘记','Forget')}</button>
      </SettingRow>)}
    </div>}
    {page === 'data' && <div>
      <h3>{l('导出聊天','Export chat')}</h3>
      <SettingRow title={l('选择聊天','Choose chat')} stack help={l('只导出选中分支里的用户和助手文字。文字可能包含隐私，请妥善保管。','Only user and assistant text from the active branch. The text may contain private information.')}>
        <Choice title={l('选择聊天','Choose chat')} value={chatId} onChange={setChatId}
          options={data.sessions.map(chat => [chat.id, chat.title])}/>
        <button type="button" data-testid="export-chat" className="desk-button" disabled={busy}
          onClick={() => void run(download)}><Download size={15}/>{l('导出 JSON','Export JSON')}</button>
      </SettingRow>
    </div>}
    {page === 'data' && <ArchiveChats key={data.activeId} activeId={data.activeId} refresh={data.refresh}/>}
    {page === 'import' && <div>
      <h3>{l('导入到 ','Import to ')}{data.space?.name}</h3>
      <p>{l('支持本应用导出的 JSON 和 ChatGPT 的 conversations.json。只读取选中分支的文字，忽略工具、附件和系统指令。','Supports exported chat JSON and ChatGPT conversations.json. Only selected branch text is imported. Tools, attachments and system prompts are omitted.')}</p>
      <input type="file" accept=".json,application/json" data-testid="import-file" disabled={busy}
        onChange={e => { const file = e.target.files?.[0]; if (file) void run(() => load(file)); }}/>
      {chosen && <div>
        <SettingRow title={l('选择聊天','Choose chat')} stack>
          <Choice title={l('选择聊天','Choose chat')} value={selected} onChange={i => { setSelected(Number(i)); setConfirm(''); }}
            options={imports.map((item,index) => [index,item.title])}/>
        </SettingRow>
        <details><summary>{l('预览消息','Preview messages')} ({chosen.messages.length})</summary>
          {chosen.messages.map((m,i) => <p key={i}><b>{m.role === 'user' ? l('你','You') : l('助手','Assistant')}</b> {m.content}</p>)}
        </details>
        <SettingRow title={l('我已检查消息内容','I have reviewed this transcript')}
          help={l('新建只读权限聊天。导入时不会调用模型。继续聊天时，这些文字会成为上下文。','New read-only permission chat. No model call on import. Text becomes context when you continue the chat.')}>
          <input className="setting-switch" type="checkbox" data-testid="import-confirm" checked={confirm === 'yes'}
            aria-label={l('确认导入内容','Confirm import')} onChange={e => setConfirm(e.target.checked ? 'yes' : '')}/>
        </SettingRow>
        <button type="button" className="desk-button" data-testid="import-chat" disabled={busy || confirm !== 'yes' || !spaceId}
          onClick={() => void run(async () => {
            await api.importChat({ ...chosen, spaceId: spaceId!, confirmed: true });
            await data.refresh(); setConfirm(''); setImports([]);
            setStatus(l('已导入。返回应用后可在项目中查看。','Imported. Find it in your project.'));
          })}><FileUp size={15}/>{l('导入聊天','Import chat')}</button>
      </div>}
    </div>}
    {status && <p role="status">{status}</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
