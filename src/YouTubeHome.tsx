import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import { api, ApiError, errorMessage } from './api';
import { Busy } from './components';
import { Button, Sheet } from './design/ui';
import QrCode from './QrCode';
import { countdown } from './settings/rows';
import { itemKey } from './types';
import type { Connection, MediaItem } from './types';
import './home.css';
import './sign-in.css';

type Page = { items: MediaItem[]; nextPageToken: string | null };
type Flow = { userCode: string; verificationUrl: string; qrUrl: string; interval: number; expiresAt: number };
type Poll = { status: 'pending' | 'ok' | 'denied' | 'expired'; interval?: number };

export default function YouTubeHome({ connection, refresh, filter, children }: { connection: Connection; refresh: number; filter: (items: MediaItem[]) => MediaItem[]; children: (item: MediaItem) => ReactNode }) {
  const [signedIn, setSignedIn] = useState(!!connection.youtubeHome), [signing, setSigning] = useState(false);
  const [items, setItems] = useState<MediaItem[]>([]), [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [attempt, setAttempt] = useState(0);
  const path = `/youtube/${encodeURIComponent(connection.id)}/home`;
  useEffect(() => {
    if (!signedIn) return;
    const controller = new AbortController();
    setBusy(true); setError('');
    api<Page>(`${path}${refresh || attempt ? '?refresh=1' : ''}`, undefined, undefined, controller.signal)
      .then(page => { if (!controller.signal.aborted) { setItems(page.items); setNext(page.nextPageToken); } })
      .catch(reason => { if (controller.signal.aborted) return; if (reason instanceof ApiError && reason.status === 409) setSignedIn(false); setError(errorMessage(reason)); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [path, signedIn, refresh, attempt]);
  async function more() {
    setBusy(true); setError('');
    try {
      const page = await api<Page>(`${path}?pageToken=${encodeURIComponent(next!)}`);
      setItems(previous => [...new Map([...previous, ...page.items].map(item => [item.id, item])).values()]); setNext(page.nextPageToken);
    } catch (reason) { setError(errorMessage(reason)); if (reason instanceof ApiError && reason.status === 410) setNext(null); }
    finally { setBusy(false); }
  }
  async function signOut() {
    setBusy(true); setError('');
    try { await api(`${path}/sign-in`, undefined, 'DELETE'); setSignedIn(false); setItems([]); setNext(null); }
    catch (reason) { setError(errorMessage(reason)); } finally { setBusy(false); }
  }
  const shown = filter(items);
  return <>
    {!signedIn && <div className="tp-note"><div><b>Your YouTube Home feed</b><p>{error || 'See the same suggestions here as in the YouTube app. Sign in once with your phone. YouTube has no official way to do this, so it can stop working.'}</p></div><Button small onClick={() => setSigning(true)}>Sign in</Button></div>}
    {signedIn && <section className="tp-row" aria-labelledby="yt-foryou">
      <div className="tp-rowhead"><h2 id="yt-foryou">For You</h2><button type="button" className="link" disabled={busy} onClick={() => void signOut()}>Sign out</button></div>
      {error && <div className="tp-note" role="alert"><p>{error}</p><Button small onClick={() => setAttempt(value => value + 1)}>Try again</Button></div>}
      <div className="tp-grid c4">{shown.map(item => <div key={itemKey(item)}>{children(item)}</div>)}</div>
      {busy && <div className="lib-busy"><Busy label="Loading your Home feed…" /></div>}
      {next && !busy && <div className="lib-more"><Button onClick={() => void more()}>Load more</Button></div>}
    </section>}
    {signing && <SignIn path={path} onClose={() => setSigning(false)} onDone={() => { setSigning(false); setError(''); setSignedIn(true); }} />}
  </>;
}

function SignIn({ path, onClose, onDone }: { path: string; onClose: () => void; onDone: () => void }) {
  const [flow, setFlow] = useState<Flow | null>(null), [problem, setProblem] = useState(''), [generation, setGeneration] = useState(0), [now, setNow] = useState(Date.now);
  useEffect(() => {
    let dead = false, timer = 0;
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    setFlow(null); setProblem('');
    const poll = async (interval: number) => {
      if (dead) return;
      try {
        const result = await api<Poll>(`${path}/sign-in/poll`, {});
        if (dead) return;
        if (result.status === 'ok') { onDone(); return; }
        if (result.status === 'pending') { const wait = Math.max(interval, result.interval || 0); timer = window.setTimeout(() => void poll(wait), wait * 1000); return; }
        setFlow(null); setProblem(result.status === 'denied' ? 'Sign-in was not allowed on the phone. Get a new code to try again.' : 'This code expired. Get a new one to sign in.');
      } catch (reason) { if (!dead) { setFlow(null); setProblem(errorMessage(reason)); } }
    };
    api<Flow>(`${path}/sign-in`, {}).then(started => { if (dead) return; setFlow(started); timer = window.setTimeout(() => void poll(started.interval), started.interval * 1000); })
      .catch(reason => { if (!dead) setProblem(errorMessage(reason)); });
    return () => { dead = true; window.clearTimeout(timer); window.clearInterval(tick); };
  }, [path, generation]);
  const close = () => { void api(`${path}/sign-in?cancel=1`, undefined, 'DELETE').catch(() => {}); onClose(); };
  return <Sheet title="Sign in to YouTube" onClose={close}>
    <div className="si-body">
      <div className="si-left">
        <ol className="si-steps">
          <li><span className="si-n" aria-hidden="true">1</span><p>Scan the code with your phone’s camera, or go to <b>google.com/device</b></p></li>
          <li><span className="si-n" aria-hidden="true">2</span><p>Enter the code <b className="mono">{flow?.userCode || '…'}</b></p></li>
          <li><span className="si-n" aria-hidden="true">3</span><p>Choose your Google account and allow YouTube on TV</p></li>
        </ol>
        {problem && <p className="si-problem" role="alert">{problem}</p>}
      </div>
      <div className="si-code" role="group" aria-label="Sign-in code">
        {flow ? <QrCode value={flow.qrUrl} label="QR code that opens google.com/device with the code filled in" /> : <div className="si-qr-empty" aria-hidden="true" />}
        <p className="si-big mono" aria-live="polite">{flow ? flow.userCode : problem ? '' : 'Getting a code…'}</p>
        <div className="si-new">
          {flow && <span>New code in {countdown((flow.expiresAt - now) / 1000)}</span>}
          <Button disabled={!flow && !problem} onClick={() => setGeneration(value => value + 1)}><RefreshCw aria-hidden="true" />New code</Button>
        </div>
      </div>
    </div>
  </Sheet>;
}
