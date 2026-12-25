import { useEffect, useState } from 'react';
import { LockKeyhole, Plus, ShieldCheck, UsersRound } from 'lucide-react';
import { api, errorMessage } from '../api';
import type { Auth, Profile } from '../types';
import { HouseholdCodePrompt, ProfileFace } from '../ProfileEditor';
import { readStartupProfile, writeStartupProfile } from '../startup-profile';
import { BackButton, Group, IconMark, LinkRow, PageError, SelectRow } from './rows';

const limits = (p: Profile) => [p.kids ? 'Kids profile' : '', p.maxAge === null || p.maxAge === undefined ? '' : p.maxAge === 0 ? 'All ages only' : `Up to ${p.maxAge}`, p.hideAdult || p.kids ? 'Adult content hidden' : '', p.locked ? 'Code to open' : ''].filter(Boolean).join(' · ') || 'No limits';
const Face = ({ profile }: { profile: Profile }) => <ProfileFace profile={profile} className="st-av st-face" />;

export default function ProfilesPage({ auth, onEdit, onAdd, onSwitch, onHistory, onToast }: {
  auth: Auth; onEdit: (id: string, parental?: boolean) => void; onAdd: () => void; onSwitch: () => void; onHistory: () => void; onToast: (message: string) => void;
}) {
  const userId = auth.user!.id, active = auth.profiles.find(p => p.id === auth.activeProfileId);
  const [ages, setAges] = useState(false), [hasCode, setHasCode] = useState<boolean | null>(null), [asking, setAsking] = useState(false), [error, setError] = useState('');
  const [startup, setStartup] = useState(() => readStartupProfile(userId));
  useEffect(() => {
    const controller = new AbortController();
    void api<{ householdCode: boolean }>('/profiles', undefined, undefined, controller.signal).then(r => setHasCode(r.householdCode)).catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); });
    return () => controller.abort();
  }, [auth]);
  if (ages) return <>
    <BackButton label="Profiles" onClick={() => setAges(false)} />
    <Group title="Age limits and locks" foot="Choose a profile to change its limits. Changes need the household code.">
      {auth.profiles.map(p => <LinkRow key={p.id} title={p.name} sub={limits(p)} leading={<Face profile={p} />} onClick={() => onEdit(p.id, true)} />)}
    </Group>
  </>;
  return <>
    <PageError>{error}</PageError>
    <Group title="Profiles">
      {auth.profiles.map(p => <LinkRow key={p.id} title={p.name} sub={p.id === active?.id ? 'Watching now' : 'Name, avatar, colour'} leading={<Face profile={p} />} onClick={() => onEdit(p.id)} />)}
      <LinkRow title="Add a profile" leading={<span className="st-dev" aria-hidden="true"><Plus /></span>} onClick={onAdd} />
      {auth.profiles.length > 1 && <LinkRow title="Switch profile" leading={<span className="st-dev" aria-hidden="true"><UsersRound /></span>} onClick={onSwitch} />}
    </Group>
    <Group title="Parental control">
      <LinkRow title="Age limits and locks" sub="Kids profile, highest age rating, adult content, code to open" leading={<IconMark icon={ShieldCheck} />} onClick={() => setAges(true)} />
      <LinkRow title="Household code" sub="One code for the whole household" value={hasCode === null ? undefined : hasCode ? 'Change' : 'Set'} disabled={hasCode === null} leading={<IconMark icon={LockKeyhole} />} onClick={() => setAsking(true)} />
    </Group>
    {auth.profiles.length > 1 && <Group title="Starting up" note="This screen">
      <SelectRow title="Start-up profile" sub="Skips “Who’s watching?” when TesPlay opens" value={auth.profiles.some(p => p.id === startup) ? startup : 'ask'}
        options={[['ask', 'Ask every time'] as const, ...auth.profiles.map(p => [p.id, p.name] as const)]}
        onChange={value => { setStartup(value); writeStartupProfile(userId, value === 'ask' ? '' : value); }} />
    </Group>}
    <Group title="Activity">
      <LinkRow title="Watch history" sub={`${active?.name || 'This profile'}’s recent watches`} onClick={onHistory} />
    </Group>
    {asking && hasCode !== null && <HouseholdCodePrompt hasCode={hasCode} onClose={() => setAsking(false)} onSaved={() => { setHasCode(true); setAsking(false); onToast('Household code saved.'); }} />}
  </>;
}
