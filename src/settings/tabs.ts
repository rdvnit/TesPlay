export type SettingsTab = 'playback' | 'subtitles' | 'screen' | 'sources' | 'home' | 'profiles' | 'account' | 'household' | 'conversion' | 'services';
export type SettingsPage = SettingsTab | 'root';
export const settingsLabels: Record<SettingsTab, string> = {
  playback: 'Playback', subtitles: 'Subtitles and audio', screen: 'Screen and car', sources: 'Sources', home: 'Home and Live TV',
  profiles: 'Profiles', account: 'Account and devices', household: 'Household accounts', conversion: 'Video conversion', services: 'Online services',
};
export const settingsMenu: readonly { title: string; owner?: boolean; tabs: readonly SettingsTab[] }[] = [
  { title: 'Watching', tabs: ['playback', 'subtitles', 'screen'] },
  { title: 'Your library', tabs: ['sources', 'home'] },
  { title: 'You', tabs: ['profiles', 'account'] },
  { title: 'Server', owner: true, tabs: ['household', 'conversion', 'services'] },
];
export const ownerTab = (tab: SettingsPage) => settingsMenu.some(group => group.owner && group.tabs.some(entry => entry === tab));
const legacy: Record<string, SettingsTab> = { content: 'home', connections: 'sources', accounts: 'account', browsers: 'account', server: 'conversion' };

export function settingsTabFromUrl(search: string): SettingsPage | null {
  const params = new URLSearchParams(search);
  const value = params.get('settings') ?? (params.get('view') === 'settings' ? params.get('section') || 'root' : null);
  if (value === null) return null;
  if (value === 'root') return 'root';
  return Object.hasOwn(settingsLabels, value) ? value as SettingsTab : Object.hasOwn(legacy, value) ? legacy[value] : 'playback';
}
