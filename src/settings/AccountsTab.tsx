import { lazy, Suspense, useEffect, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { api, errorMessage } from '../api';
import { Busy } from '../components';
import type { Auth, Connection } from '../types';
import AuthorizedBrowsers from '../AuthorizedBrowsers';
import QrCode, { isLocalOnlyUrl } from '../QrCode';
import { Group, LinkRow, Row, SelectRow } from './rows';
import { readStartupProfile, writeStartupProfile } from '../startup-profile';

const Accounts = lazy(() => import('../Accounts'));
export const PASSWORD_PAGE = '/account/password';
type ServerInfo = { serverName?: string; version?: string; publicUrl?: string };

export default function AccountsTab({ auth, connections, roomId, screenPaired, phone, onManageProfiles, onHistory, onPairPhone, onFullscreen, onRemote, onSignOut, onRemovedCurrent, onToast }: {
  auth: Auth; connections: Connection[]; roomId: string; screenPaired: boolean; phone: boolean;
  onManageProfiles: () => void; onHistory: () => void; onPairPhone: () => void; onFullscreen: () => void; onRemote: () => void;
  onSignOut: () => Promise<void>; onRemovedCurrent: () => Promise<void>; onToast: (message: string) => void;
}) {
  const user = auth.user!, owner = user.role === 'owner';
  const profile = auth.profiles.find(p => p.id === auth.activeProfileId);
  const [page, setPage] = useState<'main' | 'password' | 'forgot'>('main');
  const [startup, setStartup] = useState(() => auth.profiles.some(p => p.id === readStartupProfile(user.id)) ? readStartupProfile(user.id) : 'ask');
  const [info, setInfo] = useState<ServerInfo>({}), [googleSignIn, setGoogleSignIn] = useState(false), [ownGoogle, setOwnGoogle] = useState<string | null>(null);
  const [sent, setSent] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle'), [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void api<ServerInfo>('/settings', undefined, undefined, controller.signal).then(setInfo).catch(() => {});
    void api<{ enabled: boolean }>('/auth/google/device', undefined, undefined, controller.signal).then(r => setGoogleSignIn(r.enabled)).catch(() => {});
    return () => controller.abort();
  }, []);
  const passwordUrl = `${(info.publicUrl || location.origin).replace(/\/$/, '')}${PASSWORD_PAGE}`;
  async function changePassword() {
    setPage('password'); setError('');
    if (!screenPaired || !roomId) { setSent('idle'); return; }
    setSent('sending');
    try { await api('/remote/screen/open', { roomId, page: 'account-password' }); setSent('sent'); }
    catch (e) { setSent('failed'); setError(errorMessage(e)); }
  }
  const back = <button type="button" className="st-back" onClick={() => setPage('main')}><ChevronLeft aria-hidden="true" />Accounts</button>;

  if (page === 'password') return <>
    {back}
    <Group title="Change your password" foot="After a change, other screens signed in to your account sign out. This screen stays signed in.">
      <div className="st-pair">
        <QrCode value={passwordUrl} label="QR code that opens the password page on your phone" />
        <div className="st-pairtext">
          {sent === 'sent' ? <p role="status"><b>Check your phone.</b> The password page is opening on the phone paired with this screen.</p>
            : sent === 'sending' ? <p role="status">Opening the password page on your paired phone…</p>
            : <p>Scan with your phone’s camera and sign in there if asked. You type the new password on the phone, never on this screen.</p>}
          {sent === 'sent' && <p className="st-exp">Nothing on the phone? Scan the code instead.</p>}
          {error && <p className="form-error" role="alert">{error}</p>}
          {isLocalOnlyUrl(passwordUrl) && <p className="st-exp">This address only works on this computer. Set TesPlay’s public HTTPS address on the server to use your phone.</p>}
        </div>
      </div>
    </Group>
  </>;
  if (page === 'forgot') return <>
    {back}
    <Group title="Forgot a password?">
      <Row title="Someone in your household" sub="Open Settings › Accounts on your phone, choose their account and set a new password there. They are signed out everywhere." />
      <Row title="Your own owner password" sub={<>On the server, run <code className="mono">docker compose exec app node scripts/reset-password.mjs {user.username}</code>. It prints a new password once and signs you out on every device.</>} />
    </Group>
    <p className="st-foot">TesPlay can’t send reset links yet, so a reset always happens on your phone or on the server.</p>
  </>;

  return <>
    {error && <p className="form-error" role="alert">{error}</p>}
    <Group title="You">
      <Row title={user.name} sub={[user.username, owner ? 'Server owner' : user.canManageConnections ? 'Personal account' : 'Household member'].filter(Boolean).join(' · ')}
        leading={<span className="st-av" style={profile?.color ? { background: profile.color, color: 'var(--on-tint)' } : undefined} aria-hidden="true">{Array.from(user.name)[0]?.toUpperCase()}</span>} />
      <LinkRow title="Profiles" value={profile?.name} sub="Switch, add or remove profiles" onClick={onManageProfiles} />
      {auth.profiles.length > 1 && <SelectRow title="Start-up profile" sub="On this screen. Choose a profile to skip “Who’s watching?” when TesPlay opens."
        value={startup} options={[['ask', 'Ask every time'] as const, ...auth.profiles.map(p => [p.id, p.name] as const)]}
        onChange={value => { setStartup(value); writeStartupProfile(user.id, value === 'ask' ? '' : value); }} />}
      <LinkRow title="Watch history" sub={`${profile?.name || 'This profile'}’s recent watches`} onClick={onHistory} />
    </Group>
    <Group title="This screen">
      <LinkRow title="Pair a phone" sub={screenPaired ? 'A phone remote is connected' : 'Show a QR code to use your phone as a remote'} onClick={onPairPhone} />
      <LinkRow title="Open in fullscreen" sub="Through Theater on your Tesla screen" onClick={onFullscreen} />
      {phone && <LinkRow title="Phone remote" sub="Control an authorized screen from this phone" onClick={onRemote} />}
      <LinkRow title="Sign out" sub="Sign out of TesPlay on this screen" danger onClick={() => void onSignOut().catch(e => onToast(errorMessage(e)))} />
    </Group>
    {owner && <Suspense fallback={<Busy label="Loading household accounts…" />}>
      <Accounts connections={connections} onToast={onToast} googleSignIn={googleSignIn} onLinks={links => setOwnGoogle(links.find(l => l.accountId === user.id)?.email || null)} />
    </Suspense>}
    <Group title="Sign-in and security" foot={screenPaired ? 'Your paired phone opens the password page by itself; you can also scan the code that appears.' : 'Scan the code that appears with your phone. After a change, other screens signed in to your account sign out.'}>
      {googleSignIn && <Row title="Google account" leading={<span className="st-av st-av-g" aria-hidden="true">G</span>}
        sub={owner ? ownGoogle ? `${ownGoogle} · sign in by scanning the code on the car` : 'Not linked. Link it in Household above.' : 'Ask the server owner to link your Google account to sign in by scanning a code.'} />}
      <LinkRow title="Password" sub="Change it on your phone, not on this screen" value="Change on phone" onClick={() => void changePassword()} />
      {owner && <LinkRow title="Forgot a password?" sub="Reset it for someone in your household" onClick={() => setPage('forgot')} />}
    </Group>
    <AuthorizedBrowsers onRemovedCurrent={onRemovedCurrent} />
    <Group title="About">
      <Row title="Server" sub={info.serverName || 'TesPlay'}><span className="val">{info.version ? `Version ${info.version}` : ''}</span></Row>
    </Group>
  </>;
}
