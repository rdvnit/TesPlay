import { useEffect, useState } from 'react';
import { RefreshCw, Tv } from 'lucide-react';
import { api, errorMessage } from '../api';
import type { Connection } from '../types';
import Connections from '../Connections';
import QrCode, { isLocalOnlyUrl } from '../QrCode';
import { IconMark, LinkRow, MiniButton, PageError, SwitchRow, countdown } from './rows';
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

function FreeTvRow({ onChanged, onError }: { onChanged: () => Promise<void>; onError: (message: string) => void }) {
  const [freeTv, setFreeTv] = useState<{ enabled: boolean; channels?: number } | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void api<{ enabled: boolean; channels: number }>('/free-tv', undefined, undefined, controller.signal).then(setFreeTv).catch(e => { if (!controller.signal.aborted) onError(errorMessage(e)); });
    return () => controller.abort();
  }, [onError]);
  async function save(enabled: boolean) {
    setBusy(true); onError('');
    try { const saved = await api<{ enabled: boolean }>('/free-tv', { enabled }, 'PUT'); setFreeTv(value => ({ ...value, enabled: saved.enabled })); await onChanged(); }
    catch (e) { onError(errorMessage(e)); } finally { setBusy(false); }
  }
  return <SwitchRow title="Free TV" tag="Owner" sub={`${freeTv?.channels ? `${freeTv.channels} official` : 'Official'} 24/7 news channels, for everyone on this server`} leading={<IconMark icon={Tv} />}
    checked={!!freeTv?.enabled} disabled={!freeTv || busy} onChange={enabled => void save(enabled)} />;
}

export default function SourcesPage({ setup, owner, connections, canManage, onRefresh, onBrowse, initialType, onInitialUsed }: {
  setup: ReturnType<typeof useSetupCode>; owner: boolean; connections: Connection[]; canManage: boolean; onRefresh: () => Promise<void>;
  onBrowse: (c: Connection) => void; initialType?: string; onInitialUsed: () => void;
}) {
  const [refreshing, setRefreshing] = useState(false), [error, setError] = useState('');
  async function refreshAll() {
    setRefreshing(true); setError('');
    try { await onRefresh(); window.dispatchEvent(new Event('tesplay:refresh-home')); } catch (e) { setError(errorMessage(e)); } finally { setRefreshing(false); }
  }
  const phoneAdd = owner && (setup.code?.canAddConnections ?? true) && <div className="st-pair">
    {setup.code && setup.status === 'waiting' ? <QrCode value={setup.code.url} label="QR code for adding a source from your phone" /> : <div className="st-qr-empty" aria-hidden="true" />}
    <div className="st-pairtext">
      <b className="st-pairtitle">Use your phone</b>
      {setup.error ? <PageError>{setup.error}</PageError>
        : setup.status === 'done' ? <p className="st-done" role="status"><b>{setup.added || 'Your source'} was added.</b> It’s in your list above.</p>
        : setup.status === 'expired' ? <p role="status">This code expired.</p>
        : <p>Scan the code, choose a service and sign in there. This screen updates by itself.</p>}
      {setup.code && setup.status === 'waiting' && !setup.error && <div className="st-coderow"><p className="mono st-code">{setup.code.code.slice(0, 4)} {setup.code.code.slice(4)}</p><p className="st-exp">Expires in {countdown(setup.secondsLeft)}</p></div>}
      {setup.code && isLocalOnlyUrl(setup.code.url) && <p className="st-exp">This address only works on this computer. Set TesPlay’s public HTTPS address on the server to use your phone.</p>}
      <MiniButton onClick={setup.renew}>New code</MiniButton>
    </div>
  </div>;
  const listed = owner ? connections.filter(c => c.type !== 'freetv') : connections;
  const rows = <>
    {owner && <FreeTvRow onChanged={onRefresh} onError={setError} />}
    <LinkRow title={refreshing ? 'Refreshing…' : 'Refresh all sources'} sub="Sources reload only when you ask" leading={<IconMark icon={RefreshCw} />} disabled={refreshing} onClick={() => void refreshAll()} />
  </>;
  return <>
    <PageError>{error}</PageError>
    {canManage ? <Connections layout="sheet" embedded connections={listed} onRefresh={onRefresh} onBrowse={onBrowse} initialType={initialType} onInitialUsed={onInitialUsed}
      preview={false} onSignIn={() => {}} sourceRows={rows} addFirst={phoneAdd} />
      : <SourceList connections={listed} busy={false} rows={rows} onBrowse={onBrowse} onTest={async () => {}} onEdit={async () => {}} onCategories={() => {}} onPlexOptions={async () => {}} onDelete={() => {}} />}
  </>;
}
