import { useEffect, useState } from 'react';
import { KeyRound, UserRound } from 'lucide-react';
import { api, errorMessage } from '../api';
import { Busy } from '../components';
import { browserLanguages } from '../online-subtitles';
import { KeyRow } from './KeyForm';
import LanguageRow from './LanguageRow';
import { Group, IconMark, PageError, Row } from './rows';

type OpenSubtitles = { configured: boolean; hasAccount: boolean; languages: string[]; keyEnd?: string; username?: string };
type Tmdb = { configured: boolean; fromEnvironment: boolean; keyEnd?: string };
const savedKey = (end?: string) => <>Saved{end && <>, ends in <code>{end}</code></>}</>;

export default function ServicesPage() {
  const [tmdb, setTmdb] = useState<Tmdb | null>(null), [subs, setSubs] = useState<OpenSubtitles | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController(), failed = (e: unknown) => { if (!controller.signal.aborted) setError(errorMessage(e)); };
    void api<Tmdb>('/settings/tmdb', undefined, undefined, controller.signal).then(setTmdb).catch(failed);
    void api<OpenSubtitles>('/settings/opensubtitles', undefined, undefined, controller.signal).then(setSubs).catch(failed);
    return () => controller.abort();
  }, []);
  async function run(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  const saveTmdb = async (key: string) => setTmdb(await api<Tmdb>('/settings/tmdb', { key }, 'PUT'));
  const saveSubs = async (patch: object) => setSubs(await api<OpenSubtitles>('/settings/opensubtitles', patch, 'PUT'));
  const languages = subs?.languages.length ? subs.languages : browserLanguages();
  if (!tmdb && !subs && !error) return <Busy label="Loading online services…" />;
  return <>
    <PageError>{error}</PageError>
    {tmdb && <Group title="Discover and images (TMDB)" foot={<>Fills Discover and shows TMDB posters, backgrounds and logos for films and series. A title that TMDB can’t match keeps the image from its own source. Get a free key at <a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noreferrer">themoviedb.org</a>. This product uses the TMDB API but is not endorsed or certified by TMDB.</>}>
      {tmdb.fromEnvironment ? <Row title="API key" sub="Set by TMDB_API_KEY in the server's environment." leading={<IconMark icon={KeyRound} />} />
        : <KeyRow title="API key" icon={<KeyRound />} saved={tmdb.configured ? savedKey(tmdb.keyEnd) : undefined} empty="Not set up yet" busy={busy} works="This key works. Save it to use it."
          fields={[{ name: 'key', label: 'New TMDB API key or read access token', min: 20 }]}
          onTest={({ key }) => api('/settings/tmdb/test', { key })} onSave={({ key }) => saveTmdb(key)} onRemove={() => void run(() => saveTmdb(''))} />}
    </Group>}
    {subs && <Group title="Subtitle search (OpenSubtitles)" foot={<>Lets the player search OpenSubtitles.com. Get a free key at <a href="https://www.opensubtitles.com/consumers" target="_blank" rel="noreferrer">opensubtitles.com/consumers</a>. Without an account you get 5 downloads a day.</>}>
      <KeyRow title="API key" icon={<KeyRound />} saved={subs.configured ? savedKey(subs.keyEnd) : undefined} empty="Not set up yet" busy={busy} works="This key works. Save it to use it."
        fields={[{ name: 'key', label: 'New OpenSubtitles API key', min: 16 }]}
        onTest={({ key }) => api('/settings/opensubtitles/test', { key })} onSave={({ key }) => saveSubs({ key, languages })} onRemove={() => void run(() => saveSubs({ key: '' }))} />
      {subs.configured && <>
        <KeyRow title="Account" icon={<UserRound />} saved={subs.hasAccount ? subs.username ? `Signed in as ${subs.username}` : 'Saved' : undefined} empty="Optional. Raises the daily download limit." add="Sign in" busy={busy} works="Signed in. Save it to use this account."
          fields={[{ name: 'username', label: 'OpenSubtitles username', secret: false }, { name: 'password', label: 'Password' }]}
          onTest={({ username, password }) => api('/settings/opensubtitles/test', { username, password })} onSave={({ username, password }) => saveSubs({ username, password })} onRemove={() => void run(() => saveSubs({ username: '', password: '' }))} />
        <LanguageRow value={languages} disabled={busy} onChange={next => void run(() => saveSubs({ languages: next }))} />
      </>}
    </Group>}
  </>;
}
