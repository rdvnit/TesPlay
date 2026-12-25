import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Captions, ChevronLeft, ChevronRight, Cloud, Cpu, House, Library, Monitor, Play, Smartphone, UserRound, UsersRound } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { api } from '../api';
import type { Auth, Connection, Preferences } from '../types';
import { Sheet } from '../design/ui';
import { canLive } from '../iptv-library';
import { serverQuality } from '../media-servers';
import { UI_SCALE_CHANGE } from '../ui-scale';
import PlaybackPage from './PlaybackPage';
import SubtitlesPage from './SubtitlesPage';
import ScreenPage from './ScreenPage';
import SourcesPage, { useSetupCode } from './SourcesPage';
import HomePage from './HomePage';
import ProfilesPage from './ProfilesPage';
import AccountPage from './AccountPage';
import HouseholdPage from './HouseholdPage';
import ConversionPage from './ConversionPage';
import ServicesPage from './ServicesPage';
import { ownerTab, settingsLabels as labels, settingsMenu } from './tabs';
import type { SettingsPage, SettingsTab } from './tabs';
import './settings.css';

const SMALL = '(max-width: 720px)';
const watchWidth = (changed: () => void) => {
  window.addEventListener('resize', changed); window.addEventListener(UI_SCALE_CHANGE, changed);
  return () => { window.removeEventListener('resize', changed); window.removeEventListener(UI_SCALE_CHANGE, changed); };
};
const OWNER_ONLY = 'Only you, the owner, can change these.';
const leads: Record<SettingsTab, string> = {
  playback: 'For this screen. A setting marked “Every screen” follows you to your other screens.',
  subtitles: 'The languages you prefer, and how subtitles look.',
  screen: 'For this screen only.',
  sources: 'Where your movies, series, channels and videos come from.',
  home: 'What you see when you open TesPlay.',
  profiles: 'Everyone who watches with your account, each with their own list and history.',
  account: 'Your sign-in, and every screen and phone that uses it.',
  household: `${OWNER_ONLY} People who sign in to your server with their own account.`,
  conversion: `${OWNER_ONLY} They apply to every screen.`,
  services: `${OWNER_ONLY} Keys stay on this server.`,
};
const icons: Record<SettingsTab, LucideIcon> = { playback: Play, subtitles: Captions, screen: Monitor, sources: Library, home: House, profiles: UserRound, account: Smartphone, household: UsersRound, conversion: Cpu, services: Cloud };

export default function SettingsSheet({ tab, onTab, onClose, auth, connections, preferences, preferencesBusy, preferencesReady, onHideYouTubeShorts, onPlexDirectPlay, onReloadPreferences,
  onReloadConnections, onBrowse, onEditProfile, onProfiles, onArrange, onHistory, onPairPhone, onFullscreen, onRemote, onSignOut, onRemovedCurrent, onToast, initialConnection, onInitialUsed, phone, roomId, screenPaired }: {
  tab: SettingsPage; onTab: (tab: SettingsPage) => void; onClose: () => void;
  auth: Auth; connections: Connection[]; preferences: Preferences; preferencesBusy: boolean; preferencesReady: boolean;
  onHideYouTubeShorts: (value: boolean) => Promise<void>; onPlexDirectPlay: (value: boolean) => Promise<void>; onReloadPreferences: () => Promise<void>;
  onReloadConnections: () => Promise<void>; onBrowse: (connection: Connection) => void;
  onEditProfile: (id: string, parental?: boolean) => void; onProfiles: (mode: 'pick' | 'add') => void; onArrange: (target: 'home' | 'live') => void;
  onHistory: () => void; onPairPhone: () => void; onFullscreen: () => void; onRemote: () => void;
  onSignOut: () => Promise<void>; onRemovedCurrent: () => Promise<void>; onToast: (message: string) => void;
  initialConnection?: string; onInitialUsed: () => void; phone: boolean; roomId: string; screenPaired: boolean;
}) {
  const user = auth.user!, owner = user.role === 'owner', canManage = user.canManageConnections ?? owner;
  const profileName = auth.profiles.find(p => p.id === auth.activeProfileId)?.name;
  const small = useSyncExternalStore(watchWidth, () => window.matchMedia(SMALL).matches);
  if (ownerTab(tab) && !owner) tab = 'root';
  const menu = small && tab === 'root', current: SettingsTab = tab === 'root' ? 'playback' : tab;
  const [sourcesSeen, setSourcesSeen] = useState(false);
  if (current === 'sources' && !sourcesSeen) setSourcesSeen(true);
  const setup = useSetupCode(owner && sourcesSeen, onReloadConnections);
  const [info, setInfo] = useState<{ version?: string; publicUrl?: string }>({}), [googleSignIn, setGoogleSignIn] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void api<typeof info>('/settings', undefined, undefined, controller.signal).then(setInfo).catch(() => {});
    void api<{ enabled: boolean }>('/auth/google/device', undefined, undefined, controller.signal).then(r => setGoogleSignIn(r.enabled)).catch(() => {});
    return () => controller.abort();
  }, []);
  const lead = useRef<HTMLParagraphElement>(null), from = useRef(tab);
  useEffect(() => {
    if (small && from.current !== tab) (menu ? document.querySelector<HTMLElement>(`[data-settings="${from.current}"]`) : lead.current)?.focus();
    from.current = tab;
  }, [tab, small, menu]);
  const added = connections.filter(c => !c.builtIn).length;
  const values: Partial<Record<SettingsTab, string>> = { sources: added ? String(added) : undefined, profiles: profileName };
  const nav = <nav className="du-st-nav" aria-label="Settings sections">
    {settingsMenu.filter(group => owner || !group.owner).map(group => <section className="du-st-navgroup" key={group.title}>
      <p>{group.title}{group.owner && <span>Owner</span>}</p>
      <div className={menu ? 'tp-list' : undefined}>{group.tabs.map(entry => {
        const Icon = icons[entry];
        return <button type="button" key={entry} data-settings={entry} className={menu ? 'tp-li' : 'du-st-navitem'} aria-current={!menu && current === entry ? 'page' : undefined} onClick={() => onTab(entry)}>
          <span className="st-icon" aria-hidden="true"><Icon /></span><span className="grow">{menu ? <b>{labels[entry]}</b> : labels[entry]}</span>{values[entry] && <span className="val">{values[entry]}</span>}{menu && <ChevronRight className="tp-chev" aria-hidden="true" />}
        </button>;
      })}</div>
    </section>)}
    {info.version && <p className="du-st-version">TesPlay version {info.version}</p>}
  </nav>;
  const back = small && !menu ? <button type="button" className="tp-sheet-x" aria-label="Back to Settings" onClick={() => onTab('root')}><ChevronLeft aria-hidden="true" /></button> : undefined;
  return <Sheet title={back ? labels[current] : 'Settings'} onClose={onClose} leading={back} className={`st-sheet du-settings${small ? ' is-small' : ''}`}>
    {menu ? <div className="du-st"><div className="du-st-side">{nav}</div></div> : <div className="du-st">
      {!small && <div className="du-st-side">{nav}</div>}
      <div className="du-st-main st-page" key={current}>
        <div className="du-st-head">{!small && <h3 className="du-st-title">{labels[current]}</h3>}<p className="du-st-lede" ref={lead} tabIndex={-1}>{leads[current]}</p></div>
        {current === 'playback' && <PlaybackPage auth={auth} preferences={preferences} preferencesBusy={preferencesBusy} preferencesReady={preferencesReady} hasMediaServer={connections.some(c => serverQuality(c.type))} onPlexDirectPlay={onPlexDirectPlay} />}
        {current === 'subtitles' && <SubtitlesPage auth={auth} />}
        {current === 'screen' && <ScreenPage phone={phone} onFullscreen={onFullscreen} />}
        {current === 'sources' && <SourcesPage setup={setup} owner={owner} connections={connections} canManage={canManage} onRefresh={onReloadConnections} onBrowse={onBrowse} initialType={initialConnection} onInitialUsed={onInitialUsed} />}
        {current === 'home' && <HomePage profileName={profileName || 'This profile'} hasLiveTv={connections.some(canLive)} preferences={preferences} preferencesBusy={preferencesBusy} preferencesReady={preferencesReady}
          onHideYouTubeShorts={onHideYouTubeShorts} onReloadPreferences={onReloadPreferences} onCustomizeHome={() => onArrange('home')} onEditLiveTv={() => onArrange('live')} />}
        {current === 'profiles' && <ProfilesPage auth={auth} onEdit={onEditProfile} onAdd={() => onProfiles('add')} onSwitch={() => onProfiles('pick')} onHistory={onHistory} onToast={onToast} />}
        {current === 'account' && <AccountPage auth={auth} publicUrl={info.publicUrl} googleSignIn={googleSignIn} roomId={roomId} screenPaired={screenPaired} phone={phone}
          onPairPhone={onPairPhone} onRemote={onRemote} onSignOut={onSignOut} onRemovedCurrent={onRemovedCurrent} onToast={onToast} />}
        {current === 'household' && <HouseholdPage username={user.username} googleSignIn={googleSignIn} connections={connections} onToast={onToast} />}
        {current === 'conversion' && <ConversionPage />}
        {current === 'services' && <ServicesPage />}
      </div>
    </div>}
  </Sheet>;
}
