import { useCallback, useState } from 'react';
import { Library, Server, SlidersHorizontal, UserRound } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Auth, Connection, Preferences } from '../types';
import { Sheet } from '../design/ui';
import PlaybackTab from './PlaybackTab';
import ServerTab from './ServerTab';
import SourcesTab, { useSetupCode } from './SourcesTab';
import AccountsTab from './AccountsTab';
import { settingsLabels as labels } from './tabs';
import type { SettingsPage, SettingsTab } from './tabs';
import { serverQuality } from '../media-servers';
import './settings.css';

export default function SettingsSheet({ tab, onTab, onClose, auth, connections, preferences, preferencesBusy, preferencesReady, onAutoplay, onHideYouTubeShorts, onPlexDirectPlay, onReloadPreferences,
  onReloadConnections, onBrowse, onManageProfiles, onHistory, onPairPhone, onFullscreen, onRemote, onSignOut, onRemovedCurrent, onToast, initialConnection, onInitialUsed, phone, roomId, screenPaired }: {
  tab: SettingsPage; onTab: (tab: SettingsPage) => void; onClose: () => void;
  auth: Auth; connections: Connection[]; preferences: Preferences; preferencesBusy: boolean; preferencesReady: boolean;
  onAutoplay: (value: boolean) => Promise<void>; onHideYouTubeShorts: (value: boolean) => Promise<void>; onPlexDirectPlay: (value: boolean) => Promise<void>; onReloadPreferences: () => Promise<void>;
  onReloadConnections: () => Promise<void>; onBrowse: (connection: Connection) => void;
  onManageProfiles: () => void; onHistory: () => void; onPairPhone: () => void; onFullscreen: () => void; onRemote: () => void;
  onSignOut: () => Promise<void>; onRemovedCurrent: () => Promise<void>; onToast: (message: string) => void;
  initialConnection?: string; onInitialUsed: () => void; phone: boolean; roomId: string; screenPaired: boolean;
}) {
  const user = auth.user!, owner = user.role === 'owner', canManage = user.canManageConnections ?? owner;
  if (tab === 'server' && !owner) tab = 'playback';
  const onAdded = useCallback(() => onReloadConnections(), [onReloadConnections]);
  const [sourcesSeen, setSourcesSeen] = useState(tab === 'sources');
  if (tab === 'sources' && !sourcesSeen) setSourcesSeen(true);
  const setup = useSetupCode(owner && sourcesSeen, onAdded);
  const current: SettingsTab = tab === 'root' ? 'playback' : tab;
  const sections: SettingsTab[] = owner ? ['playback', 'accounts', 'sources', 'server'] : ['playback', 'accounts', 'sources'];
  const values: Partial<Record<SettingsTab, string>> = { accounts: user.name, sources: connections.length ? String(connections.length) : undefined, server: owner ? 'Owner' : undefined };
  const nav = <nav className="du-st-nav" aria-label="Settings sections">
    {sections.map(section => <button type="button" key={section} className="du-st-navitem" aria-current={current === section ? 'page' : undefined} onClick={() => onTab(section)}>
      <Icon icon={icons[section]} /><span className="grow">{labels[section]}</span>{values[section] && <span className="val">{values[section]}</span>}
    </button>)}
  </nav>;
  return <Sheet title="Settings" onClose={onClose} className="st-sheet du-settings">
    <div className="du-st">
      <div className="du-st-side"><p className="du-st-lede">Playback, your accounts, sources and the server behind this TesPlay.</p>{nav}</div>
      <div className="du-st-main st-page" key={current}>
        <h3 className="du-st-title">{labels[current]}</h3>
        {current === 'playback' && <PlaybackTab auth={auth} preferences={preferences} preferencesBusy={preferencesBusy} preferencesReady={preferencesReady}
          onAutoplay={onAutoplay} onHideYouTubeShorts={onHideYouTubeShorts} hasMediaServer={connections.some(c => serverQuality(c.type))} onPlexDirectPlay={onPlexDirectPlay} onReloadPreferences={onReloadPreferences} />}
        {current === 'server' && owner && <ServerTab onConnectionsChanged={onReloadConnections} />}
        {current === 'sources' && <SourcesTab setup={owner ? setup : null} connections={connections} canManage={canManage} onRefresh={onReloadConnections} onBrowse={onBrowse}
          initialType={initialConnection} onInitialUsed={onInitialUsed} />}
        {current === 'accounts' && <AccountsTab auth={auth} connections={connections} roomId={roomId} screenPaired={screenPaired} phone={phone}
          onManageProfiles={onManageProfiles} onHistory={onHistory} onPairPhone={onPairPhone} onFullscreen={onFullscreen} onRemote={onRemote}
          onSignOut={onSignOut} onRemovedCurrent={onRemovedCurrent} onToast={onToast} />}
      </div>
    </div>
  </Sheet>;
}

const icons: Record<SettingsTab, LucideIcon> = { playback: SlidersHorizontal, sources: Library, accounts: UserRound, server: Server };
const Icon = ({ icon: Glyph }: { icon: LucideIcon }) => <span className="st-icon" aria-hidden="true"><Glyph /></span>;
