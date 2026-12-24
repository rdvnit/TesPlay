import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowRightLeft, AudioLines, Cpu, Film, KeyRound, Layers, Minus, Plus, RefreshCw, Sun, Tv, UserRound } from 'lucide-react';
import { api, errorMessage } from '../api';
import { Busy } from '../components';
import { Group, RadioRow, Row, SelectRow, SwitchRow, MiniButton } from './rows';
import { KeyRow } from './KeyForm';
import LanguageRow from './LanguageRow';
import { browserLanguages } from '../online-subtitles';

type OpenSubtitles = { configured: boolean; hasAccount: boolean; languages: string[]; keyEnd?: string; username?: string };
type Tmdb = { configured: boolean; fromEnvironment: boolean; keyEnd?: string };

type Policy = { serverProcessing: 'passthrough' | 'copy' | 'convert'; maxConversions: number; hardwareAcceleration: 'auto' | 'off'; convertHdr: boolean; ffmpegAvailable?: boolean; hardwareEncoder?: string | null; jobs?: number; conversions?: number };
const modes = [
  ['passthrough', 'Pass through only', 'Lowest load. Some IPTV channels may stay silent or stutter on older cars.', ArrowRightLeft],
  ['copy', 'Repackage and convert sound', 'Rewraps video without re-encoding and turns AC-3, E-AC-3 and DTS sound into AAC.', AudioLines],
  ['convert', 'Also convert video', 'Re-encodes HEVC, 4K and 10-bit video to H.264. Heavy without a GPU.', Film],
] as const;

const icon = (glyph: ReactNode) => <span className="st-icon" aria-hidden="true">{glyph}</span>;

export default function ServerTab({ onConnectionsChanged }: { onConnectionsChanged: () => Promise<void> }) {
  const [policy, setPolicy] = useState<Policy | null>(null), [freeTv, setFreeTv] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [tmdb, setTmdb] = useState<Tmdb | null>(null), [subs, setSubs] = useState<OpenSubtitles | null>(null);
  const load = useCallback(async (signal?: AbortSignal) => {
    const [nextPolicy, nextFreeTv] = await Promise.all([api<Policy>('/processing/policy', undefined, undefined, signal), api<{ enabled: boolean }>('/free-tv', undefined, undefined, signal)]);
    if (!signal?.aborted) { setPolicy(nextPolicy); setFreeTv(nextFreeTv.enabled); }
    const nextTmdb = await api<Tmdb>('/settings/tmdb', undefined, undefined, signal).catch(() => null);
    if (!signal?.aborted) setTmdb(nextTmdb);
    const nextSubs = await api<OpenSubtitles>('/settings/opensubtitles', undefined, undefined, signal).catch(() => null);
    if (!signal?.aborted) setSubs(nextSubs);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); });
    return () => controller.abort();
  }, [load]);
  async function run(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  const savePolicy = (patch: Partial<Policy>) => run(async () => { const saved = await api<Policy>('/processing/policy', patch, 'PATCH'); setPolicy(value => ({ ...value, ...saved })); });
  const saveTmdb = async (key: string) => setTmdb(await api<Tmdb>('/settings/tmdb', { key }, 'PUT'));
  const saveSubs = async (patch: object) => setSubs(await api<OpenSubtitles>('/settings/opensubtitles', patch, 'PUT'));
  const languages = subs?.languages.length ? subs.languages : browserLanguages();
  const savedKey = (end?: string) => <>Saved{end && <>, ends in <code>{end}</code></>}</>;
  if (!policy && !error) return <Busy label="Loading server settings…" />;
  const conversions = policy?.maxConversions ?? 1;
  return <>
    <p className="st-lead">Only the owner can change these. They apply to every screen.</p>
    {error && <p className="form-error" role="alert">{error}</p>}
    {policy && <>
      <Group title="What the server may do" role="radiogroup" foot={policy.ffmpegAvailable === false ? 'FFmpeg isn’t available in this container, so the server can only pass streams through.' : undefined}>
        {modes.map(([id, title, sub, Icon]) => <RadioRow key={id} checked={policy.serverProcessing === id} disabled={busy} onSelect={() => void savePolicy({ serverProcessing: id })}
          title={<>{title}{id === 'copy' && <span className="st-tag st-rec">Recommended</span>}</>} sub={sub} leading={icon(<Icon />)} />)}
      </Group>
      <Group title="Conversions" foot={policy.hardwareEncoder ? `Using ${policy.hardwareEncoder} for conversions.` : 'No GPU found in the container. Conversions use the CPU.'}>
        <Row title={policy.jobs ? `${policy.jobs} stream${policy.jobs === 1 ? '' : 's'} being processed` : 'Nothing being processed'} sub={policy.jobs ? `${policy.conversions || 0} converting video` : 'Right now'}
          leading={icon(<i className={`st-dot${policy.jobs ? '' : ' is-off'}`} />)}>
          <MiniButton aria-label="Refresh what the server is doing" disabled={busy} onClick={() => void run(() => load())}><RefreshCw aria-hidden="true" /></MiniButton>
        </Row>
        <Row title="Conversions at the same time" leading={icon(<Layers />)}>
          <div className="st-step" role="group" aria-label="Conversions at the same time">
            <button type="button" aria-label="One fewer conversion at the same time" disabled={busy || conversions <= 0} onClick={() => void savePolicy({ maxConversions: conversions - 1 })}><Minus aria-hidden="true" /></button>
            <output aria-live="polite">{conversions}</output>
            <button type="button" aria-label="One more conversion at the same time" disabled={busy || conversions >= 8} onClick={() => void savePolicy({ maxConversions: conversions + 1 })}><Plus aria-hidden="true" /></button>
          </div>
        </Row>
        <SelectRow title="Hardware acceleration" leading={icon(<Cpu />)} value={policy.hardwareAcceleration} disabled={busy} options={[['auto', 'Automatic'], ['off', 'Off']]} onChange={hardwareAcceleration => void savePolicy({ hardwareAcceleration })} />
        <SwitchRow title="Convert HDR colours for normal screens" sub="Stops HDR films looking grey when the server converts them. Uses more processor power." leading={icon(<Sun />)} checked={policy.convertHdr} disabled={busy} onChange={convertHdr => void savePolicy({ convertHdr })} />
      </Group>
    </>}
    {freeTv !== null && <Group title="Free TV" foot="Broadcasters’ own free 24/7 streams, for every account.">
      <SwitchRow title="Show free TV channels" leading={icon(<Tv />)} checked={freeTv} disabled={busy} onChange={enabled => void run(async () => {
        const saved = await api<{ enabled: boolean }>('/free-tv', { enabled }, 'PUT');
        setFreeTv(saved.enabled);
        await onConnectionsChanged();
      })} />
    </Group>}
    {tmdb && <Group title="Discover and images (TMDB)" foot={<>Fills Discover and shows TMDB posters, backgrounds and logos for films and series. A title that TMDB can't match keeps the image from its own source. Get a free key at <a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noreferrer">themoviedb.org</a>. It stays on this server. This product uses the TMDB API but is not endorsed or certified by TMDB.</>}>
      {tmdb.fromEnvironment ? <Row title="API key" sub="Set by TMDB_API_KEY in the server's environment." leading={icon(<KeyRound />)} />
        : <KeyRow title="API key" icon={<KeyRound />} saved={tmdb.configured ? savedKey(tmdb.keyEnd) : undefined} empty="Not set up yet" busy={busy} works="This key works. Save it to use it."
          fields={[{ name: 'key', label: 'New TMDB API key or read access token', min: 20 }]}
          onTest={({ key }) => api('/settings/tmdb/test', { key })} onSave={({ key }) => saveTmdb(key)} onRemove={() => void run(() => saveTmdb(''))} />}
    </Group>}
    {subs && <Group title="Subtitles (OpenSubtitles)" foot={<>Lets the player search OpenSubtitles.com. Get a free key at <a href="https://www.opensubtitles.com/consumers" target="_blank" rel="noreferrer">opensubtitles.com/consumers</a>. Without an account you get 5 downloads a day. The key and password stay on this server.</>}>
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
