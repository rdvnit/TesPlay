import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { ChevronRight, MonitorSmartphone, X } from 'lucide-react';
import { Button, Switch } from './design/ui';
import { beginPlaybackGesture } from './playback-audio';
import { errorMessage } from './api';
import { linkedScreens, type LinkedMember, type LinkedOffer, type LinkedPort } from './linked-screens';
import { screenKind } from './linked-sync';
import type { MediaItem } from './types';

export const useLinkedScreens = () => useSyncExternalStore(linkedScreens.subscribe, linkedScreens.getSnapshot);

export function useLinkedPlayback({ identity, rear, player, sourceId, onOpen }: { identity: string; rear: boolean; player: MediaItem | null; sourceId?: string; onOpen: (item: MediaItem, sourceId?: string) => void }) {
  useLayoutEffect(() => { linkedScreens.setOpener(onOpen); });
  useEffect(() => identity ? linkedScreens.start(screenKind(navigator.userAgent, navigator.maxTouchPoints, rear), onOpen) : undefined, [identity, rear]);
  useEffect(() => { linkedScreens.playerChanged(player, sourceId); }, [player, sourceId]);
  const { room } = useLinkedScreens();
  return room?.role === 'follower';
}

export function useLinkedPort(port: LinkedPort, playback: unknown, held: boolean, ...changes: unknown[]) {
  const latest = useRef(port);
  latest.current = port;
  useEffect(() => linkedScreens.attach(() => latest.current, held), [playback]);
  useEffect(() => linkedScreens.changed(), changes);
}

const statusText: Record<LinkedMember['status'], string> = { ok: 'In step', 'catching-up': 'Catching up', tap: 'Needs a tap', held: 'Paused there', alone: 'By itself' };
const offerTitle = (offer: LinkedOffer) => offer.subtitle || offer.title;

export function LinkedNotice({ hidden }: { hidden: boolean }) {
  const { offers, note, busy, room } = useLinkedScreens();
  const [dismissed, setDismissed] = useState<string[]>([]);
  const offer = room ? undefined : offers.find(candidate => !dismissed.includes(candidate.id));
  if (hidden) return null;
  if (note) return <div className="toast lk-note" role="status"><MonitorSmartphone size={18} aria-hidden="true" /><span>{note}</span></div>;
  if (!offer) return null;
  const title = offerTitle(offer);
  return <div className="toast lk-toast" role="status">
    <MonitorSmartphone size={18} aria-hidden="true" />
    <span>Playing on {offer.name}{title && <>: <b>{title}</b></>}</span>
    <button type="button" className="tp-btn small" disabled={busy} onClick={() => { beginPlaybackGesture(); void linkedScreens.join(offer.id); }}>Join</button>
    <button type="button" className="icon-button" aria-label="Dismiss" onClick={() => setDismissed(list => [...list, offer.id].slice(-20))}><X size={17} /></button>
  </div>;
}

export function LinkedNote() {
  const { note } = useLinkedScreens();
  return note ? <div className="pl-hold lk-pill glass" role="status">{note}</div> : null;
}

export function LinkedScreensRow({ onOpen }: { onOpen: () => void }) {
  const { available, room } = useLinkedScreens();
  if (!available) return null;
  const others = room ? room.screens.length - 1 : 0;
  const value = !room ? 'Off' : room.role === 'follower' ? room.leader : others ? `${others} watching along` : 'On';
  return <button type="button" className="ps-row" onClick={onOpen}><span className="ps-ico" aria-hidden="true"><MonitorSmartphone /></span><span className="ps-lbl">Linked screens</span><span className="ps-val">{value}</span><ChevronRight className="ps-chev" aria-hidden="true" /></button>;
}

export function LinkedScreensPanel({ head, item }: { head: ReactNode; item: MediaItem }) {
  const { room, offers, screens, asked, busy } = useLinkedScreens();
  const [error, setError] = useState('');
  useEffect(() => {
    void linkedScreens.refresh();
    const timer = window.setInterval(() => void linkedScreens.refresh(), 5000);
    return () => window.clearInterval(timer);
  }, []);
  const leading = room?.role === 'leader', live = room?.live ?? item.type === 'live';
  const share = (on: boolean) => { setError(''); void (on ? linkedScreens.share() : linkedScreens.leave()).catch(reason => setError(errorMessage(reason))); };
  const members = room?.screens.filter(screen => !screen.you) || [];
  const idle = screens.filter(screen => !offers.some(offer => offer.name === screen.name));
  return <section className="zs ps-sheet glass-strong" aria-label="Linked screens">
    {head}
    <div className="zs-scroll">
      {room?.role === 'follower' ? <>
        <p className="zs-label">Watching together</p>
        <div className="zs-group">{members.map(screen => <div key={screen.id} className="ps-row"><span className="ps-lbl">{screen.name}</span><span className="ps-val">{screen.leader ? 'Shares this video' : live ? 'Same channel' : statusText[screen.status]}</span></div>)}</div>
        <div className="zs-group"><button type="button" className="ps-row" onClick={() => void linkedScreens.leave()}><span className="ps-lbl">Stop watching along</span></button></div>
      </> : <>
        <div className="zs-group"><div className="ps-row"><span className="ps-lbl">Share this video</span><Switch label="Share this video" checked={leading} disabled={busy} onChange={share} /></div></div>
        {error && <p className="ps-note" role="alert">{error}</p>}
        {leading && <>
          <p className="zs-label">Watching along</p>
          <div className="zs-group">{members.length ? members.map(screen => <div key={screen.id} className="ps-row ps-source lk-row"><span className="ps-lbl">{screen.name}<small>{live ? 'Same channel' : statusText[screen.status]}</small></span><Button small aria-label={`Unlink ${screen.name}`} onClick={() => void linkedScreens.remove(screen.id)}>Unlink</Button></div>) : <p className="ps-note" role="status">No other screen has joined yet.</p>}</div>
          {idle.length > 0 && <>
            <p className="zs-label">Open screens</p>
            <div className="zs-group">{idle.map(screen => <div key={screen.id} className="ps-row ps-source lk-row"><span className="ps-lbl">{screen.name}<small>{screen.watching ? 'Playing something else' : 'Ready'}</small></span><Button small disabled={asked.includes(screen.id)} aria-label={`Ask ${screen.name} to join`} onClick={() => void linkedScreens.invite(screen.id)}>{asked.includes(screen.id) ? 'Asked' : 'Ask to join'}</Button></div>)}</div>
          </>}
        </>}
        {!leading && offers.length > 0 && <>
          <p className="zs-label">Playing on other screens</p>
          <div className="zs-group">{offers.map(offer => <div key={offer.id} className="ps-row ps-source lk-row"><span className="ps-lbl">{offer.name}{offerTitle(offer) && <small>{offerTitle(offer)}</small>}</span><Button small disabled={busy} aria-label={`Join ${offer.name}`} onClick={() => { beginPlaybackGesture(); void linkedScreens.join(offer.id); }}>Join</Button></div>)}</div>
        </>}
      </>}
      <p className="zs-foot">{live ? 'Live TV opens the same channel on each screen, but not at the same second. Every screen uses its own stream from your IPTV account.'
        : room ? 'Play, pause, skip and speed work for everyone. Sound, subtitles and quality stay separate.'
        : 'Other screens signed in to your account can join and stay in step. Profiles without limits see the title you share, even if your profile has a code.'}</p>
    </div>
  </section>;
}
