// Only app-local, non-text combinations. Escape, palette, find, composing,
// emergency stop, Enter and Tab remain independent of custom bindings.
export const defaultBindings = Object.freeze({
  mode: 'Ctrl+Shift+M',
  fork: 'Ctrl+Shift+F',
  handoff: 'Ctrl+Shift+H',
  settings: 'Ctrl+,',
  sidebar: 'Alt+1',
  collapse: 'Alt+2',
  inspector: 'Alt+3',
  temporary: '',
  skills: '',
  browser: '',
  computer: '',
});
export type ShortcutAction = keyof typeof defaultBindings;
export type DesktopBindings = Record<ShortcutAction, string>;
export const actions = Object.keys(defaultBindings) as ShortcutAction[];
export const choices = [
  'Ctrl+,', ...Array.from('123456789', n => 'Alt+' + n),
  ...Array.from('ABDEFGHKLMOSUY', key => 'Ctrl+Shift+' + key),
];

export function parseBindings(input: unknown): DesktopBindings {
  if (!input || Array.isArray(input) || typeof input !== 'object') throw new Error('Invalid shortcuts');
  const result: DesktopBindings = { ...defaultBindings };
  for (const [action, shortcut] of Object.entries(input)) {
    if (!Object.hasOwn(defaultBindings, action) || typeof shortcut !== 'string' ||
        (shortcut !== '' && !choices.includes(shortcut))) throw new Error('Invalid shortcut');
    result[action as ShortcutAction] = shortcut;
  }
  const keys = Object.values(result).filter(Boolean);
  if (keys.length !== new Set(keys).size) throw new Error('Duplicate shortcut');
  return result;
}
