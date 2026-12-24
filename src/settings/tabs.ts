export type SettingsTab = 'playback' | 'server' | 'sources' | 'accounts';
export type SettingsPage = SettingsTab | 'root';
export const settingsLabels: Record<SettingsTab, string> = { playback: 'Playback', server: 'Server', sources: 'Sources', accounts: 'Accounts' };
const legacy: Record<string, SettingsTab> = { content: 'playback', connections: 'sources', account: 'accounts', browsers: 'accounts', profiles: 'accounts' };

export function settingsTabFromUrl(search: string): SettingsPage | null {
  const params = new URLSearchParams(search);
  const value = params.get('settings') ?? (params.get('view') === 'settings' ? params.get('section') || 'playback' : null);
  if (value === null) return null;
  if (value === 'root') return 'root';
  return value in settingsLabels ? value as SettingsTab : legacy[value] || 'playback';
}
