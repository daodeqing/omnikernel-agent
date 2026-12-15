import { useEffect } from 'react';
import type { UiMode } from '../../../src/types';

export interface KeyboardShortcutsOptions {
  disabled: boolean;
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

      if (mod && !e.shiftKey && lower === 'k') {
        e.preventDefault();
        onTogglePalette();
        return;
      }

      if (mod && e.shiftKey && lower === 'm') {
        e.preventDefault();
        onToggleUiMode(uiMode === 'control' ? 'visual' : 'control');
        return;
      }

      if (mod && e.shiftKey && lower === 'f') {
        e.preventDefault();
        onForkLatest();
        return;
      }

      if (mod && e.shiftKey && lower === 'h') {
        e.preventDefault();
        onOpenHandoff();
        return;
      }

      if (mod && e.key === ',') {
        e.preventDefault();
        onToggleSettings();
        return;
      }

      if (e.altKey && e.key === '1') {
        e.preventDefault();
        onToggleLeftRailOrDrawer();
        return;
      }

      if (e.altKey && e.key === '2') {
        e.preventDefault();
        onCollapseSidebars();
        return;
      }

      if (e.altKey && e.key === '3') {
        e.preventDefault();
        onToggleRightInspector();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    disabled,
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
