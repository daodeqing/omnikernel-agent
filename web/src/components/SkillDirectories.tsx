import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { shortPath } from './SettingRow';

type Sources = Awaited<ReturnType<typeof api.skillDirectories>>;
type Scope = 'project' | 'user';

export function SkillDirectories({ sessionId, spaceId, onRefresh }: {
  sessionId: string;
  spaceId?: string;
  onRefresh: () => Promise<void>;
}) {
  const en = useI18n().locale === 'en';
  const [list, setList] = useState<Sources>({ roots: [], choices: [] });
  const [folder, setFolder] = useState('');
  const [scope, setScope] = useState<Scope>('project');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  const composingRef = useRef(false);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    api.skillDirectories(sessionId).then(data => { if (alive) setList(data); })
      .catch(err => { if (alive) setError(String(err)); });
    return () => { alive = false; };
  }, [sessionId, revision, open]);
  const update = async (op?: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await op?.();
      await onRefresh();
      setRevision(n => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const add = (path: string, target: Scope) => update(async () => {
    await api.addSkillRoot({ path: path.trim(), scope: target, spaceId: target === 'project' ? spaceId : undefined, checkDirectory: true });
    if (path === folder) setFolder('');
  });
  const badge = (kind: Scope) => kind === 'project' ? (en ? 'Project' : '当前项目') : (en ? 'All projects' : '所有项目');
  const control = 'px-2 py-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] hover:border-[var(--accent)] disabled:opacity-50';
  return (
    <details className="min-w-0 pt-2 border-t border-[var(--border-subtle)] [overflow-wrap:anywhere]"
      onToggle={e => setOpen(e.currentTarget.open)} data-testid="skill-directories">
      <summary className="cursor-pointer font-medium">{en ? 'Skill folders' : '管理技能目录'}</summary>
      <fieldset disabled={busy} className="mt-2 space-y-2 min-w-0 text-[11px]">
        <p className="text-[var(--fg-muted)]">{en
          ? 'Removing a folder leaves local files untouched.'
          : '移除目录仅移除记录，不删本地文件。'}</p>
        {list.roots.map(root => (
          <div className="flex flex-wrap items-center gap-1" key={root.id} data-testid="skill-source">
            <span className="flex-1 min-w-0" title={root.path}>{badge(root.scope)} · {shortPath(root.path)}
              {!root.exists && <span className="text-[var(--status-warn)]"> · {en ? 'Not found' : '路径不存在'}</span>}
              {!root.enabled && <span> · {en ? 'Disabled' : '已禁用'}</span>}
            </span>
            <button type="button" className={control} onClick={() => void update(() => api.removeSkillRoot(root.id))}>
              {en ? 'Remove' : '移除'}
            </button>
          </div>
        ))}
        <div className="flex flex-wrap gap-1">
          {list.choices.map(choice => (
            <button type="button" key={choice.path} className={control} data-testid="add-known-root" title={choice.path}
              onClick={() => void add(choice.path, choice.scope)}>+ {badge(choice.scope)} · {choice.label}</button>
          ))}
        </div>
        <input className="w-full min-w-0 bg-[var(--bg-canvas)] rounded-[var(--radius-sm)] p-1.5 border border-[var(--border-subtle)]"
          value={folder} onChange={e => setFolder(e.target.value)} data-testid="skill-folder" autoComplete="off" spellCheck={false}
          onCompositionStart={() => { composingRef.current = true; }}
          onCompositionEnd={() => { composingRef.current = false; }}
          onKeyDown={e => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            if (e.nativeEvent.isComposing || e.keyCode === 229 || composingRef.current) return;
            if (folder.trim() && !busy) void add(folder, scope);
          }}
          placeholder={en ? 'Folder path' : '输入目录路径'} aria-label={en ? 'Folder' : '目录路径'} />
        <div className="flex flex-wrap items-center gap-1.5">
          <select className={control + ' bg-[var(--bg-surface)]'} value={scope} aria-label={en ? 'Scope' : '生效范围'}
            onChange={e => setScope(e.target.value as Scope)}>
            <option value="project">{badge('project')}</option>
            <option value="user">{badge('user')}</option>
          </select>
          <button type="button" className={control} data-testid="skill-add" disabled={!folder.trim()} onClick={() => void add(folder, scope)}>
            {en ? 'Add' : '添加'}
          </button>
          <button type="button" className={control} onClick={() => void update()}>{en ? 'Refresh' : '重新扫描'}</button>
        </div>
        {error && <div role="alert" className="text-[var(--status-danger)]">{error}</div>}
      </fieldset>
    </details>
  );
}
