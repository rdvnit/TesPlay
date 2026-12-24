import { Bookmark, Film, GalleryVerticalEnd, House, Search, Smartphone, SquarePlay, Tv, UserRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { AvatarMark } from './ProfileEditor';
import type { Profile } from './types';

export type NavigationView = 'home' | 'live' | 'movies' | 'series' | 'apps' | 'list' | 'settings';
type Props = {
  view: string;
  phone: boolean;
  signedIn: boolean;
  searchOpen: boolean;
  profileOpen?: boolean;
  profile?: Pick<Profile, 'name' | 'color'>;
  recordings: boolean;
  recordingsActive: boolean;
  overArt: boolean;
  onNavigate: (view: NavigationView) => void;
  onRecordings: () => void;
  onSearch: () => void;
  onRemote: () => void;
  onProfile: () => void;
  onSignIn: () => void;
};

const tabs = [
  { view: 'home', label: 'Home', Icon: House },
  { view: 'live', label: 'Live TV', Icon: Tv },
  { view: 'movies', label: 'Movies', Icon: Film },
  { view: 'series', label: 'Series', Icon: GalleryVerticalEnd },
  { view: 'apps', label: 'YouTube', Icon: SquarePlay },
] as const;

export function PlayMark() {
  return <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5z" /></svg>;
}
export function RecordIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="3.5" fill="currentColor" /></svg>;
}

export default function Navigation({ view, phone, signedIn, searchOpen, profileOpen = false, profile, recordings, recordingsActive, overArt, onNavigate, onRecordings, onSearch, onRemote, onProfile, onSignIn }: Props) {
  const current = (next: string) => !recordingsActive && !searchOpen && view === next ? 'page' as const : undefined;
  const [floating, setFloating] = useState(false);
  useEffect(() => {
    const update = () => setFloating(window.scrollY > 8);
    update();
    window.addEventListener('scroll', update, { passive: true });
    return () => window.removeEventListener('scroll', update);
  }, []);
  return <header className={`tp tp-nav du-nav${overArt ? ' over' : ''}${floating ? ' is-floating' : ''}`}>
    <button type="button" className="tp-mark" aria-label="TesPlay home" onClick={() => onNavigate('home')}><PlayMark /><span>TesPlay<span className="tp-mark-dot">.</span></span></button>
    <div className="du-bar">
      <nav className="du-bar-tabs" aria-label="Main navigation">
        {tabs.map(tab => <button type="button" key={tab.view} className="du-item" aria-label={tab.label} title={tab.label} aria-current={current(tab.view)} onClick={() => onNavigate(tab.view)}><tab.Icon aria-hidden="true" strokeWidth={2.2} /></button>)}
        <button type="button" className="du-item" aria-label="My List" title="My List" aria-current={current('list')} onClick={() => onNavigate('list')}><Bookmark aria-hidden="true" strokeWidth={2.2} /></button>
        {recordings && <button type="button" className="du-item" aria-label="Recordings" title="Recordings" aria-current={recordingsActive && !searchOpen ? 'page' : undefined} onClick={onRecordings}><RecordIcon /></button>}
      </nav>
      <span className="du-bar-sep" aria-hidden="true" />
      <button type="button" className="du-item" aria-label="Search everything" title="Search  /" aria-expanded={searchOpen} aria-haspopup="dialog" onClick={onSearch}><Search aria-hidden="true" strokeWidth={2.2} /></button>
      {phone && <button type="button" className="du-item" aria-label="Phone remote" title="Phone remote" onClick={onRemote}><Smartphone aria-hidden="true" strokeWidth={2.2} /></button>}
      <button type="button" className={signedIn ? 'du-item du-avatar' : 'du-item'} aria-haspopup="dialog" aria-expanded={profileOpen}
        aria-label={signedIn ? `Switch profile, current ${profile?.name || 'profile'}` : 'Sign in'} title={signedIn ? 'Profiles' : 'Sign in'}
        onClick={() => signedIn ? onProfile() : onSignIn()}>{signedIn && profile?.name ? <AvatarMark profile={profile} /> : <UserRound aria-hidden="true" strokeWidth={2.2} />}</button>
    </div>
  </header>;
}
