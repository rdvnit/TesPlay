import { useEffect, useRef, useState } from 'react';
import { ChevronRight, RefreshCw } from 'lucide-react';
import { api, ApiError, errorMessage } from './api';
import type { Auth } from './types';
import QrCode from './QrCode';
import { countdown } from './settings/rows';
import './sign-in.css';

type DeviceFlow = { id: string; userCode: string; verificationUrl: string; qrUrl: string; interval: number; expiresAt: number | string };
type Poll = { status: 'pending'; interval?: number } | { status: 'denied' | 'expired' } | { status: 'ok'; auth: Auth };
type State = { flow: DeviceFlow | null; status: 'starting' | 'pending' | 'denied' | 'expired' | 'unlinked' | 'error'; message: string };
const AUTO_RENEWALS = 3;
let starting: Promise<DeviceFlow> | null = null;
function startFlow() {
  if (starting) return starting;
  const promise = api<DeviceFlow>('/auth/google/device/start', {});
  starting = promise;
  const clear = () => { if (starting === promise) starting = null; };
  void promise.then(clear, clear);
  return promise;
}
const host = (url: string) => { try { return new URL(url).host.replace(/^www\./, '') + new URL(url).pathname.replace(/\/$/, ''); } catch { return url; } };

export default function GoogleSignIn({ onAuth, onUseCode, onUnavailable }: { onAuth: (auth: Auth) => void; onUseCode: () => void; onUnavailable: () => void }) {
  const [state, setState] = useState<State>({ flow: null, status: 'starting', message: '' });
  const [generation, setGeneration] = useState(0), [now, setNow] = useState(Date.now);
  const renewals = useRef(0);
  useEffect(() => {
    let dead = false;
    setState({ flow: null, status: 'starting', message: '' });
    startFlow().then(flow => { if (!dead) setState({ flow, status: 'pending', message: '' }); })
      .catch(e => { if (dead) return; if (e instanceof ApiError && e.status === 404) onUnavailable(); else setState({ flow: null, status: 'error', message: errorMessage(e) }); });
    return () => { dead = true; };
  }, [generation, onUnavailable]);
  const flow = state.status === 'pending' ? state.flow : null;
  useEffect(() => {
    if (!flow) return;
    let dead = false, timer = 0, interval = Math.max(2, flow.interval || 5);
    const expiresAt = new Date(flow.expiresAt).getTime();
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    const expire = () => {
      if (renewals.current < AUTO_RENEWALS) { renewals.current++; setGeneration(value => value + 1); }
      else setState(previous => ({ ...previous, status: 'expired' }));
    };
    const poll = async () => {
      if (dead) return;
      if (Date.now() >= expiresAt) { expire(); return; }
      try {
        const result = await api<Poll>('/auth/google/device/poll', { id: flow.id });
        if (dead) return;
        if (result.status === 'ok') { onAuth(result.auth); return; }
        if (result.status === 'pending') { interval = Math.max(interval, result.interval || 0); timer = window.setTimeout(poll, interval * 1000); return; }
        if (result.status === 'expired') { expire(); return; }
        setState(previous => ({ ...previous, status: 'denied' }));
      } catch (e) {
        if (dead) return;
        if (e instanceof ApiError && e.code === 'google_unlinked') setState(previous => ({ ...previous, status: 'unlinked', message: e.message }));
        else if (e instanceof ApiError && e.status === 429) timer = window.setTimeout(poll, interval * 2000);
        else setState(previous => ({ ...previous, status: 'error', message: errorMessage(e) }));
      }
    };
    timer = window.setTimeout(poll, interval * 1000);
    return () => { dead = true; window.clearTimeout(timer); window.clearInterval(tick); };
  }, [flow, onAuth]);
  const renew = () => { renewals.current = 0; setGeneration(value => value + 1); };
  const shown = state.flow;
  const secondsLeft = shown ? (new Date(shown.expiresAt).getTime() - now) / 1000 : 0;
  const problem = { denied: 'Sign-in was not allowed on the phone. Get a new code to try again.', expired: 'This code expired. Get a new one to sign in.', unlinked: state.message, error: state.message }[state.status as 'denied'];
  return <div className="tp si-screen">
    <main className="si-main">
      <section className="si glass-strong" aria-labelledby="si-title">
        <h2 id="si-title">Sign in with your phone</h2>
        <div className="si-body">
          <div className="si-left">
            <ol className="si-steps">
              <li><span className="si-n" aria-hidden="true">1</span><p>Scan the code with your phone’s camera, or go to <b>{shown ? host(shown.verificationUrl) : 'google.com/device'}</b></p></li>
              <li><span className="si-n" aria-hidden="true">2</span><p>Enter the code <b className="mono">{shown?.userCode || '…'}</b></p></li>
              <li><span className="si-n" aria-hidden="true">3</span><p>Choose your Google account and tap Allow</p></li>
            </ol>
            {problem ? <p className="si-problem" role="alert">{problem}</p> : <p className="si-note">Ask the owner of this TesPlay to link your Google account first.</p>}
            <button type="button" className="si-textbtn" onClick={onUseCode}>Use a TesPlay code instead<ChevronRight aria-hidden="true" /></button>
          </div>
          <div className="si-code" role="group" aria-label="Sign-in code">
            {shown && state.status === 'pending' ? <QrCode value={shown.qrUrl} label={`QR code that opens ${host(shown.verificationUrl)} with the code filled in`} /> : <div className="si-qr-empty" aria-hidden="true" />}
            <p className="si-big mono" aria-live="polite">{state.status === 'pending' ? shown?.userCode : state.status === 'starting' ? 'Getting a code…' : ''}</p>
            <div className="si-new">
              {state.status === 'pending' && <span>New code in {countdown(secondsLeft)}</span>}
              <button type="button" className="tp-btn glass" onClick={renew} disabled={state.status === 'starting'}><RefreshCw aria-hidden="true" />New code</button>
            </div>
          </div>
        </div>
      </section>
    </main>
  </div>;
}
