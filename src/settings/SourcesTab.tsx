import { useEffect, useState } from 'react';
import { api, errorMessage } from '../api';
import type { Connection } from '../types';
import Connections from '../Connections';
import QrCode, { isLocalOnlyUrl } from '../QrCode';
import { Group, LinkRow, MiniButton, countdown } from './rows';
import SourceList from './SourceRows';

type SetupCode = { code: string; url: string; expiresAt: number | string; canAddConnections: boolean };
type CodeState = { code: SetupCode | null; status: 'waiting' | 'done' | 'expired'; added: string; error: string };
let creating: Promise<SetupCode> | null = null;
function createCode() {
  if (creating) return creating;
  const promise = api<SetupCode>('/setup-codes', {});
  creating = promise;
  const clear = () => { if (creating === promise) creating = null; };
  void promise.then(clear, clear);
  return promise;
}
const expiry = (code: SetupCode) => new Date(code.expiresAt).getTime();

export function useSetupCode(enabled: boolean, onAdded: () => Promise<void>) {
  const [state, setState] = useState<CodeState>({ code: null, status: 'waiting', added: '', error: '' });
  const [generation, setGeneration] = useState(0), [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!enabled) return;
    let dead = false;
    setState(previous => ({ ...previous, code: null, status: 'waiting', error: '' }));
    createCode().then(code => { if (!dead) setState(previous => ({ ...previous, code })); })
      .catch(e => { if (!dead) setState(previous => ({ ...previous, error: errorMessage(e) })); });
    return () => { dead = true; };
  }, [enabled, generation]);
  const code = state.status === 'waiting' ? state.code : null;
  useEffect(() => {
    if (!code) return;
    let dead = false;
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    const poll = window.setInterval(async () => {
      if (Date.now() >= expiry(code)) { setState(previous => ({ ...previous, status: 'expired' })); return; }
      try {
        const result = await api<{ status: CodeState['status']; connection?: { name: string } }>(`/setup-codes/${encodeURIComponent(code.code)}`);
        if (dead || result.status === 'waiting') return;
        setState(previous => ({ ...previous, status: result.status, added: result.connection?.name || previous.added }));
        if (result.status === 'done') await onAdded().catch(() => {});
      } catch {}
    }, 3000);
    return () => { dead = true; window.clearInterval(tick); window.clearInterval(poll); };
  }, [code, onAdded]);
  return { ...state, secondsLeft: state.code ? (expiry(state.code) - now) / 1000 : 0, renew: () => setGeneration(value => value + 1) };
}

export default function SourcesTab({ setup, connections, canManage, onRefresh, onBrowse, initialType, onInitialUsed }: {
  setup: ReturnType<typeof useSetupCode> | null; connections: Connection[]; canManage: boolean; onRefresh: () => Promise<void>;
  onBrowse: (c: Connection) => void; initialType?: string; onInitialUsed: () => void;
}) {
  const [addHere, setAddHere] = useState(false), [refreshing, setRefreshing] = useState(false), [error, setError] = useState('');
  const card = setup && (setup.code?.canAddConnections ?? true) && <Group title="Add from your phone">
    <div className="st-pair">
      {setup.code && setup.status === 'waiting' ? <QrCode value={setup.code.url} label="QR code for adding a source from your phone" /> : <div className="st-qr-empty" aria-hidden="true" />}
      <div className="st-pairtext">
        {setup.error ? <p className="form-error" role="alert">{setup.error}</p>
          : setup.status === 'done' ? <p className="st-done" role="status"><b>{setup.added || 'Your source'} was added.</b> It’s in your list below.</p>
          : setup.status === 'expired' ? <p role="status">This code expired.</p>
          : setup.code && <div className="st-coderow"><p className="mono st-code">{setup.code.code.slice(0, 4)} {setup.code.code.slice(4)}</p><p className="st-exp">Expires in {countdown(setup.secondsLeft)}</p></div>}
        {setup.status === 'waiting' && !setup.error && <ol className="st-steps">
          <li>Scan with your phone</li>
          <li>Choose IPTV, M3U, Plex, Jellyfin, Emby, Silo or Channels DVR</li>
          <li>Log in on the phone. This screen updates by itself.</li>
        </ol>}
        {setup.code && isLocalOnlyUrl(setup.code.url) && <p className="st-exp">This address only works on this computer. Set TesPlay’s public HTTPS address on the server to use your phone.</p>}
        <div className="st-actions">
          <MiniButton onClick={setup.renew}>New code</MiniButton>
          <MiniButton className="st-mini st-plain" aria-expanded={addHere} onClick={() => setAddHere(value => !value)}>{addHere ? 'Hide the list' : 'Add on this screen instead'}</MiniButton>
        </div>
      </div>
    </div>
  </Group>;
  return <>
    {card}
    {error && <p className="form-error" role="alert">{error}</p>}
    {canManage
      ? <Connections layout="sheet" embedded connections={connections} onRefresh={onRefresh} onBrowse={onBrowse} initialType={initialType} onInitialUsed={onInitialUsed}
        preview={false} onSignIn={() => {}} showServices={addHere || !card} />
      : <SourceList connections={connections} busy={false} onBrowse={onBrowse} onTest={async () => {}} onEdit={async () => {}} onCategories={() => {}} onPlexOptions={async () => {}} onDelete={() => {}} />}
    <Group title="Library" foot="Sources reload only when you ask, so providers aren’t asked too often.">
      <LinkRow title={refreshing ? 'Refreshing…' : 'Refresh all sources'} disabled={refreshing} onClick={async () => {
        setRefreshing(true); setError('');
        try { await onRefresh(); window.dispatchEvent(new Event('tesplay:refresh-home')); } catch (e) { setError(errorMessage(e)); } finally { setRefreshing(false); }
      }} />
    </Group>
  </>;
}
