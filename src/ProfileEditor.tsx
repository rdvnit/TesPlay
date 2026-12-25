import "./profiles.css";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from 'react';
import { Bird, Cat, Crown, Dog, Fish, Ghost, Heart, Music, Rabbit, Rocket, Star, Turtle } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { api, errorMessage } from './api';
import { Modal } from './components';
import { Sheet } from './design/ui';
import { ACCENTS, profileAccent } from './design/theme';
import { Group, SelectRow, SwitchRow, LinkRow } from './settings/rows';
import type { Profile } from './types';

const ICONS: Record<string, LucideIcon> = { cat: Cat, dog: Dog, bird: Bird, fish: Fish, rabbit: Rabbit, turtle: Turtle, rocket: Rocket, star: Star, heart: Heart, music: Music, ghost: Ghost, crown: Crown };
export const AVATARS = Object.keys(ICONS);

export function AvatarMark({ profile }: { profile: Pick<Profile, 'name' | 'avatar'> }) {
  const Icon = profile.avatar ? ICONS[profile.avatar] : undefined;
  return Icon ? <Icon className="pf-icon" aria-hidden="true" /> : <>{Array.from(profile.name)[0]?.toUpperCase()}</>;
}

export function ProfileFace({ profile, className = 'pf-avatar', children }: { profile: Pick<Profile, 'name' | 'color' | 'avatar'>; className?: string; children?: React.ReactNode }) {
  const Icon = profile.avatar ? ICONS[profile.avatar] : undefined;
  return <span className={className} style={{ background: profileAccent(profile.color) }} aria-hidden="true">
    {Icon ? <Icon className="pf-icon" /> : Array.from(profile.name)[0]?.toUpperCase()}
    {children}
  </span>;
}

export function CodePrompt({ title, note, onCode, onClose }: { title: string; note?: string; onCode: (code: string) => Promise<void>; onClose: () => void }) {
  const [code, setCode] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError('');
    try { await onCode(code); } catch (e) { setError(errorMessage(e)); setCode(''); } finally { setBusy(false); }
  };
  return <Modal title={title} onClose={onClose} className="tp pf-code">
    <form onSubmit={submit} className="pf-codeform">
      {note && <p className="sub">{note}</p>}
      <input className="tp-input pf-codeinput" data-autofocus inputMode="numeric" pattern="[0-9]{4,8}" autoComplete="off" maxLength={8} required
        aria-label="Household code" placeholder="••••" value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} />
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="form-actions"><button type="submit" className="tp-btn primary" disabled={busy || code.length < 4}>{busy ? 'Checking…' : 'Continue'}</button></div>
    </form>
  </Modal>;
}

export function HouseholdCodePrompt({ hasCode, onSaved, onClose }: { hasCode: boolean; onSaved: () => Promise<void> | void; onClose: () => void }) {
  const [current, setCurrent] = useState<string | null>(hasCode ? null : '');
  if (current === null) return <CodePrompt key="current" title="Current code" note="Enter the household code you use now." onClose={onClose}
    onCode={async code => { await api('/account/household-code/check', { code }); setCurrent(code); }} />;
  return <CodePrompt key="new" title="New household code" note="4 to 8 digits. You'll need it to open locked profiles, leave a kids profile and change parental control." onClose={onClose}
    onCode={async code => { await api('/account/household-code', { code, current }, 'PUT'); await onSaved(); }} />;
}

const AGE_OPTIONS = [['none', 'No limit'], ['0', 'All ages'], ['6', '6+'], ['9', '9+'], ['12', '12+'], ['14', '14+'], ['16', '16+'], ['18', '18+']] as const;
type AgeOption = typeof AGE_OPTIONS[number][0];

export default function ProfileEditor({ profile, householdCode, canRemove, parental = false, onSaved, onRemove, onClose }: {
  profile: Profile; householdCode: boolean; canRemove: boolean; parental?: boolean;
  onSaved: (message: string) => Promise<void> | void; onRemove: () => void; onClose: () => void;
}) {
  const [name, setName] = useState(profile.name), [avatar, setAvatar] = useState<string | null>(profile.avatar ?? null), [color, setColor] = useState(profileAccent(profile.color));
  const [kids, setKids] = useState(!!profile.kids), [maxAge, setMaxAge] = useState<AgeOption>(profile.maxAge === null || profile.maxAge === undefined ? 'none' : String(profile.maxAge) as AgeOption);
  const [hideAdult, setHideAdult] = useState(!!profile.hideAdult), [locked, setLocked] = useState(!!profile.locked);
  const [ask, setAsk] = useState<null | 'save' | 'code'>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const limits = useRef<HTMLDivElement>(null);
  useEffect(() => { if (parental) limits.current?.scrollIntoView(); }, [parental]);
  const parentalChanged = kids !== !!profile.kids || hideAdult !== !!profile.hideAdult || locked !== !!profile.locked
    || maxAge !== (profile.maxAge === null || profile.maxAge === undefined ? 'none' : String(profile.maxAge));
  const save = async (code?: string) => {
    const body = { name: name.trim(), avatar, color, ...(parentalChanged ? { kids, hideAdult, locked, maxAge: maxAge === 'none' ? null : Number(maxAge), code } : {}) };
    await api(`/profiles/${profile.id}`, body, 'PATCH');
    await onSaved(`${body.name} saved.`);
  };
  const submit = async () => {
    if (!name.trim()) { setError('Give the profile a name.'); return; }
    if (parentalChanged) { if (!householdCode) { setError('Set a household code first, below.'); return; } setAsk('save'); return; }
    setBusy(true); setError('');
    try { await save(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  return <>
    <Sheet title="Edit profile" onClose={onClose} className="pf-editor"
      leading={<button type="button" className="tp-sheet-text" onClick={onClose}>Cancel</button>}
      trailing={<button type="button" className="tp-sheet-text strong" disabled={busy} onClick={() => void submit()}>Save</button>}>
      <div className="pf-editface"><ProfileFace profile={{ name: name || profile.name, color, avatar }} className="pf-avatar pf-big" /></div>
      <label className="pf-field"><span className="eyebrow">Name</span>
        <input className="tp-input" value={name} maxLength={40} onChange={e => setName(e.target.value)} aria-label="Profile name" /></label>
      <div className="pf-field"><span className="eyebrow">Avatar</span>
        <div className="pf-choices" role="radiogroup" aria-label="Avatar">
          <button type="button" role="radio" aria-checked={!avatar} className="pf-choice" onClick={() => setAvatar(null)}><ProfileFace profile={{ name: name || profile.name, color }} className="pf-avatar pf-small" /><span className="visually-hidden">Initials</span></button>
          {AVATARS.map(key => <button type="button" role="radio" key={key} aria-checked={avatar === key} aria-label={`Avatar ${key}`} className="pf-choice" onClick={() => setAvatar(key)}>
            <ProfileFace profile={{ name, color, avatar: key }} className="pf-avatar pf-small" /></button>)}
        </div></div>
      <div className="pf-field"><span className="eyebrow">Colour</span>
        <div className="pf-choices" role="radiogroup" aria-label="Colour">
          {ACCENTS.map(accent => <button type="button" role="radio" key={accent} aria-checked={color === accent} aria-label={accent} className="pf-swatch" style={{ background: accent }} onClick={() => setColor(accent)} />)}
        </div>
        <p className="st-foot">Used across the app while this profile is the one watching.</p></div>
      <div ref={limits}><Group title="Parental control" foot={kids ? 'A kids profile only sees films and series rated for its age, never adult channels, and needs the household code to leave or to change profiles.' : 'Changes here need the household code.'}>
        <SwitchRow title="Kids profile" checked={kids} onChange={value => { setKids(value); if (value) { setHideAdult(true); if (maxAge === 'none' || Number(maxAge) > 12) setMaxAge('12'); } }} />
        <SelectRow title="Films and series up to" value={maxAge} options={kids ? AGE_OPTIONS.filter(([v]) => v !== 'none' && Number(v) <= 12) : AGE_OPTIONS} onChange={setMaxAge} />
        <SwitchRow title="Hide adult content" sub="Adult categories, channels and titles" checked={hideAdult || kids} disabled={kids} onChange={setHideAdult} />
        <SwitchRow title="Ask for the code to open" checked={locked} onChange={setLocked} />
        <LinkRow title={householdCode ? 'Change household code' : 'Set household code'} sub="One code for the whole household" onClick={() => setAsk('code')} />
      </Group></div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {canRemove && <Group title="Profile"><LinkRow title="Remove profile" danger onClick={onRemove} /></Group>}
    </Sheet>
    {ask === 'save' && <CodePrompt title="Household code" note="Enter the code to change parental control." onClose={() => setAsk(null)}
      onCode={async code => { await save(code); setAsk(null); }} />}
    {ask === 'code' && <HouseholdCodePrompt hasCode={householdCode} onClose={() => setAsk(null)} onSaved={async () => { setAsk(null); await onSaved('Household code saved.'); }} />}
  </>;
}
