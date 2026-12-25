import { useState } from 'react';
import { api, errorMessage } from './api';
import { Modal } from './components';

export type GoogleLink = { accountId: string; email: string; linkedAt: string };

export default function GoogleLinkDialog({ account, link, googleSignIn, onSaved, onClose }: {
  account: { id: string; name: string }; link?: GoogleLink; googleSignIn: boolean; onSaved: (links: GoogleLink[], message: string) => void; onClose: () => void;
}) {
  const [email, setEmail] = useState(''), [saving, setSaving] = useState(false), [error, setError] = useState('');
  async function save(next: string | null) {
    setSaving(true); setError('');
    try {
      const { links } = await api<{ links: GoogleLink[] }>(`/accounts/${account.id}/google-link`, next === null ? {} : { email: next }, next === null ? 'DELETE' : 'PUT');
      onSaved(links, next === null ? `Google unlinked from ${account.name}.` : `${next} can now sign in as ${account.name}.`);
    } catch (e) { setError(errorMessage(e)); setSaving(false); }
  }
  const close = () => { if (!saving) onClose(); };
  return <Modal title={link ? `Google account of ${account.name}` : `Link Google for ${account.name}`} onClose={close}>
    <form className="account-form" onSubmit={e => { e.preventDefault(); void save(link ? null : email.trim()); }}>
      <p className="form-help">{link ? `${link.email} can sign in as ${account.name} by scanning the code on the car.` : `${account.name} signs in on the car by scanning a code and choosing this Google account. Each Google account can belong to one TesPlay account.`}{!googleSignIn && ' Google sign-in isn’t set up on this server yet. A link starts working once it is.'}</p>
      {!link && <label>Google email<input type="email" required autoComplete="off" value={email} onChange={e => setEmail(e.target.value)} placeholder="name@gmail.com" /></label>}
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="form-actions">
        <button className={`button ${link ? 'danger' : 'primary'}`} disabled={saving}>{link ? saving ? 'Unlinking…' : 'Unlink Google account' : saving ? 'Linking…' : 'Link Google account'}</button>
        <button type="button" className="button ghost" disabled={saving} onClick={close}>Cancel</button>
      </div>
    </form>
  </Modal>;
}
