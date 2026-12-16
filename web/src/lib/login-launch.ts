// This device setting belongs to the installed desktop shell, never to daemon profiles or remote clients.
export function desktopInvoke() {
  if (typeof window !== 'undefined' && window.__OMNIKERNEL_DAEMON__?.isTauri === true) {
    return window.__TAURI__?.core?.invoke ?? window.__TAURI_INTERNALS__?.invoke;
  }
}

export async function loginLaunch(): Promise<boolean | undefined> {
  const invoke = desktopInvoke();
  if (!invoke) return undefined;
  const enabled = await invoke<boolean>('plugin:autostart|is_enabled');
  if (typeof enabled !== 'boolean') throw new Error('Invalid startup state');
  return enabled;
}

export async function changeLoginLaunch(enabled: boolean) {
  const invoke = desktopInvoke();
  if (!invoke) throw new Error('Desktop only');
  if (await loginLaunch() === enabled) return;
  await invoke(enabled ? 'plugin:autostart|enable' : 'plugin:autostart|disable');
  if (await loginLaunch() !== enabled) throw new Error('Could not verify startup setting');
}
