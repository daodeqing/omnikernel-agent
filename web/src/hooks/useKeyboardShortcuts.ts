import { useEffect } from 'react';
import { actions, type DesktopBindings } from '../../../src/desktop-shortcuts';
import type { UiMode } from '../../../src/types';

export interface KeyboardShortcutsOptions {
  disabled: boolean;
  bindings: DesktopBindings;
  onUtility: (name: 'temporary' | 'skills' | 'browser' | 'computer') => void;
  uiMode: UiMode;
  modals: {
    paletteOpen: boolean;
    handoffOpen: boolean;
    settingsOpen: boolean;
    genesOpen: boolean;
    automationOpen: boolean;
    ecosystemOpen: boolean;
    mobileQrOpen: boolean;
    leftDrawerOpen: boolean;
    rightDrawerOpen: boolean;
  };
  onCloseTopModal: () => void;
  onTogglePalette: () => void;
  onFind: () => void;
  onCloseFind?: () => void;
  onToggleUiMode: (next: UiMode) => void;
  onForkLatest: () => void;
  onOpenHandoff: () => void;
  onToggleSettings: () => void;
  onToggleLeftRailOrDrawer: () => void;
  onCollapseSidebars: () => void;
  onToggleRightInspector: () => void;
}

export function useKeyboardShortcuts(opts: KeyboardShortcutsOptions): void {
  const {
    disabled,
    bindings,
    onUtility,
    uiMode,
    modals,
    onCloseTopModal,
    onTogglePalette,
    onFind,
    onCloseFind,
    onToggleUiMode,
    onForkLatest,
    onOpenHandoff,
    onToggleSettings,
    onToggleLeftRailOrDrawer,
    onCollapseSidebars,
    onToggleRightInspector,
  } = opts;

  useEffect(() => {
    if (disabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      const mod = e.ctrlKey || e.metaKey;
      const lower = e.key.toLowerCase();

      if (e.key === 'Escape') {
        const hasOpenOverlay = Object.values(modals).some(Boolean);
        if (hasOpenOverlay) {
          onCloseTopModal();
        } else {
          onCloseFind?.();
        }
        return;
      }

      if (mod && !e.shiftKey && !e.altKey && lower === 'f' && !Object.values(modals).some(Boolean)) {
        e.preventDefault();
        onFind();
        return;
      }

      if (mod && !e.shiftKey && !e.altKey && lower === 'k') {
        e.preventDefault();
        onTogglePalette();
        return;
      }

      const key = mod && !e.altKey
        ? e.shiftKey ? 'Ctrl+Shift+' + e.key.toUpperCase() : 'Ctrl+' + e.key
        : !mod && e.altKey && !e.shiftKey ? 'Alt+' + e.key : '';
      if (!key || e.getModifierState('AltGraph')) return;
      const action = actions.find(name => bindings[name] === key);
      if (!action) return;
      if (Object.values(modals).some(Boolean) && action !== 'settings' && action !== 'collapse') return;
      e.preventDefault();
      if (e.repeat) return;
      switch (action) {
        case 'mode': onToggleUiMode(uiMode === 'control' ? 'visual' : 'control'); break;
        case 'fork': onForkLatest(); break;
        case 'handoff': onOpenHandoff(); break;
        case 'settings': onToggleSettings(); break;
        case 'sidebar': onToggleLeftRailOrDrawer(); break;
        case 'collapse': onCollapseSidebars(); break;
        case 'inspector': onToggleRightInspector(); break;
        default: onUtility(action);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    disabled,
    bindings,
    onUtility,
    uiMode,
    modals,
    onCloseTopModal,
    onTogglePalette,
    onFind,
    onCloseFind,
    onToggleUiMode,
    onForkLatest,
    onOpenHandoff,
    onToggleSettings,
    onToggleLeftRailOrDrawer,
    onCollapseSidebars,
    onToggleRightInspector,
  ]);
}
