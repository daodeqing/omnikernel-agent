import { useEffect, useRef, useState } from 'react';
import type { AppLocale, DesktopPreferences, UiMode } from '../../../src/types';
import type { ProjectNavigation } from '../components/InboxTreeSidebar';
import { ProjectDialog } from '../components/ProjectDialog';
import { api } from '../lib/api';
import type { useBootstrap } from './useBootstrap';

export function useProjectNavigation(boot: ReturnType<typeof useBootstrap>, uiMode: UiMode, locale: AppLocale,
  desktop: DesktopPreferences, disabled: boolean, select: (id: string) => void,
  temporary: () => void, settings: () => void, showSidebar: () => void) {
  const [dialog, setDialog] = useState<'new' | 'list' | null>(null);
  const [searchSignal, setSearchSignal] = useState(0);
  const started = useRef(false);
  const appliedArchive = useRef(0);
  const busy = useRef(false);
  const failed = (err: unknown) => boot.setErrorBanner(err instanceof Error ? err.message : String(err));

  async function openChat(id: string) {
    await boot.refreshBootstrap();
    select(id);
  }
  async function independent() {
    if (busy.current) return;
    busy.current = true;
    try { await openChat((await api.newIndependentChat(uiMode)).id); }
    catch (err) { failed(err); }
    finally { busy.current = false; }
  }
  async function createChat(spaceId: string) {
    if (busy.current) return;
    busy.current = true;
    try { await boot.handleCreateSession(uiMode, locale, select, spaceId); }
    finally { busy.current = false; }
  }
  function selectProject(id: string) {
    const chat = boot.sessions.find(s => !s.archived_at && s.space_id === id);
    if (chat) select(chat.id);
    else void createChat(id);
  }
  const projects: ProjectNavigation = {
    async saveInstructions(spaceId, value) {
      try { await api.updateSpace(spaceId, { projectInstructions: value }); await boot.refreshBootstrap(); return true; }
      catch (err) { failed(err); return false; }
    },
    spaces: boot.spaces, newProject: () => setDialog('new'), newChat: createChat,
    newIndependent: independent, temporary, selectProject, settings,
    name: desktop.localName, previews: desktop.showPreviews, searchSignal, blockKeyPaste: desktop.blockKeyPaste,
    async changeChat(id, patch) {
      try {
        await api.updateSession(id, patch);
        await boot.refreshBootstrap();
      } catch (err) { failed(err); }
    },
  };
  useEffect(() => {
    if (disabled) { setDialog(null); return; }
    if (started.current || !boot.bootstrapReady) return;
    started.current = true;
    if (desktop.startup === 'projects') setDialog('list');
    if (desktop.startup === 'new') void independent();
  }, [disabled, boot.bootstrapReady, desktop.startup]);
  useEffect(() => {
    if (disabled || !boot.bootstrapReady || !boot.activeSessionId) return;
    try { localStorage.setItem('omnikernel.lastChat', boot.activeSessionId); } catch { /* ephemeral profile */ }
    const days = desktop.autoArchiveDays || 0;
    if (days === appliedArchive.current) return;
    appliedArchive.current = days;
    if (days) void api.autoArchive(boot.activeSessionId).then(({ archived }) => {
      if (archived) void boot.refreshBootstrap();
    }).catch(failed);
  }, [disabled, boot.bootstrapReady, boot.activeSessionId, desktop.autoArchiveDays]);
  return {
    projects, openChat,
    search: () => { showSidebar(); setSearchSignal(n => n + 1); },
    dialog: dialog && <ProjectDialog blockKeyPaste={desktop.blockKeyPaste} spaces={boot.spaces} close={() => setDialog(null)}
      select={selectProject} showList={dialog === 'list'} create={async draft => {
        const { session } = await api.createProject({ ...draft, uiMode });
        await openChat(session.id);
      }} />,
  };
}
