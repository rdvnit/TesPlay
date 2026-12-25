import { useEffect, useState } from 'react';
import { KeyRound, QrCode as QrIcon, Smartphone } from 'lucide-react';
import { api, errorMessage } from '../api';
import type { Auth } from '../types';
import AuthorizedBrowsers from '../AuthorizedBrowsers';
import GoogleLinkDialog from '../GoogleLinkDialog';
import type { GoogleLink } from '../GoogleLinkDialog';
import QrCode, { isLocalOnlyUrl } from '../QrCode';
import { BackButton, Group, IconMark, LinkRow, MiniButton, PageError, Row } from './rows';

export const PASSWORD_PAGE = '/account/password';

export default function AccountPage({ auth, publicUrl, googleSignIn, roomId, screenPaired, phone, onPairPhone, onRemote, onSignOut, onRemovedCurrent, onToast }: {
  auth: Auth; publicUrl?: string; googleSignIn: boolean; roomId: string; screenPaired: boolean; phone: boolean;
  onPairPhone: () => void; onRemote: () => void; onSignOut: () => Promise<void>; onRemovedCurrent: () => Promise<void>; onToast: (message: string) => void;
}) {
  const user = auth.user!, owner = user.role === 'owner';
  const [changing, setChanging] = useState(false), [sent, setSent] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle'), [error, setError] = useState('');
  const [links, setLinks] = useState<GoogleLink[] | null>(null), [linking, setLinking] = useState(false);
  const link = links?.find(l => l.accountId === user.id);
  useEffect(() => {
    if (!owner || !googleSignIn) return;
    const controller = new AbortController();
    void api<{ links: GoogleLink[] }>('/accounts/google-links', undefined, undefined, controller.signal).then(r => setLinks(r.links)).catch(() => {});
    return () => controller.abort();
  }, [owner, googleSignIn]);
  const passwordUrl = `${(publicUrl || location.origin).replace(/\/$/, '')}${PASSWORD_PAGE}`;
  async function changePassword() {
    setChanging(true); setError('');
    if (!screenPaired || !roomId) { setSent('idle'); return; }
    setSent('sending');
    try { await api('/remote/screen/open', { roomId, page: 'account-password' }); setSent('sent'); }
    catch (e) { setSent('failed'); setError(errorMessage(e)); }
  }

  if (changing) return <>
    <BackButton label="Account and devices" onClick={() => { setChanging(false); setError(''); }} />
    <Group title="Change your password" foot="After a change, other screens signed in to your account sign out. This screen stays signed in.">
      <div className="st-pair">
        <QrCode value={passwordUrl} label="QR code that opens the password page on your phone" />
        <div className="st-pairtext">
          {sent === 'sent' ? <p role="status"><b>Check your phone.</b> The password page is opening on the phone paired with this screen.</p>
            : sent === 'sending' ? <p role="status">Opening the password page on your paired phone…</p>
            : <p>Scan with your phone’s camera and sign in there if asked. You type the new password on the phone, never on this screen.</p>}
          {sent === 'sent' && <p className="st-exp">Nothing on the phone? Scan the code instead.</p>}
          <PageError>{error}</PageError>
          {isLocalOnlyUrl(passwordUrl) && <p className="st-exp">This address only works on this computer. Set TesPlay’s public HTTPS address on the server to use your phone.</p>}
        </div>
      </div>
    </Group>
  </>;

  return <>
    <Group title="Sign-in">
      <Row title={user.name} sub={[user.username, owner ? 'Server owner' : user.canManageConnections ? 'Personal account' : 'Household member'].filter(Boolean).join(' · ')}
        leading={<span className="st-av" aria-hidden="true">{Array.from(user.name)[0]?.toUpperCase()}</span>} />
      <LinkRow title="Password" sub="You type the new one on your phone, never on this screen" value="Change" leading={<IconMark icon={KeyRound} />} onClick={() => void changePassword()} />
      {googleSignIn && <Row title="Google account" leading={<span className="st-av st-av-g" aria-hidden="true">G</span>}
        sub={!owner ? 'Ask the server owner to link your Google account to sign in by scanning a code.' : link ? `${link.email} · sign in by scanning the code on the car` : 'Not linked. Sign in by scanning a code once it is.'}>
        {owner && links && <MiniButton aria-label={link ? 'Unlink your Google account' : 'Link your Google account'} onClick={() => setLinking(true)}>{link ? 'Unlink' : 'Link'}</MiniButton>}
      </Row>}
    </Group>
    <Group title="Phone remote">
      {phone ? <LinkRow title="Open the remote" sub="Control a screen from this phone" leading={<IconMark icon={Smartphone} />} onClick={onRemote} />
        : <LinkRow title="Pair a phone" sub={screenPaired ? 'A phone remote is connected' : 'Show a QR code to use your phone as a remote'} leading={<IconMark icon={QrIcon} />} onClick={onPairPhone} />}
    </Group>
    <AuthorizedBrowsers onRemovedCurrent={onRemovedCurrent} />
    <div className="tp-list"><button type="button" className="tp-li st-danger" onClick={() => void onSignOut().catch(e => onToast(errorMessage(e)))}><span className="grow"><b>Sign out of this screen</b></span></button></div>
    {linking && <GoogleLinkDialog account={user} link={link} googleSignIn={googleSignIn} onClose={() => setLinking(false)} onSaved={(next, message) => { setLinks(next); setLinking(false); onToast(message); }} />}
  </>;
}
