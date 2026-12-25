import { beginPlaybackGesture, getPlaybackAudio } from "./playback-audio";
import { mediaSource } from "./media-source";
import {retainPlayerDialog} from "./retain-player-dialog";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, LoaderCircle, SkipForward, TriangleAlert, Users, RotateCw, Play, Pause, Maximize } from "lucide-react";
import { errorMessage } from "./api";
import type { MediaItem, Playback, PlaybackSettings } from "./types";
import PlayerEpisodes from "./PlayerEpisodes";
import {releasePlayback, resolvePlayback, serverVod} from "./playback-selection";
import { markUndecodable } from "./screen-capabilities";
import TesPlayer from "./TesPlayer";
import { idleRemotePlayback, type RemotePlayback } from "./remote-state";
import { Button, Sheet, Switch } from "./design/ui";
import { artTitle, episodeLabel } from "./home-rows";
import { markPassengerNoticeShown, passengerNoticeDue, writeScreenPreferences } from "./screen-preferences";
export default function Player({
  item,
  resume = 0,
  onClose,
  onProgress,
  onRemoteState,
  next,
  previous,
  episodes = [],
  episodesLoading = false,
  episodesError = "",
  settings = {},
  onNext,
  canTranscode = false,
  autoPlayNext = true,
  remoteOnly = false,
  linked = false,
  dock = null,
  docked = false,
  onExpand,
  onFailed,
}: {
  item: MediaItem;
  resume?: number;
  canTranscode?: boolean;
  autoPlayNext?: boolean;
  remoteOnly?: boolean;
  linked?: boolean;
  dock?: HTMLElement | null;
  docked?: boolean;
  onExpand?: () => void;
  onFailed?: (message: string) => void;
  onClose: () => void;
  onRemoteState?: (state:RemotePlayback)=>void;
  onProgress?: (item: MediaItem, seconds: number, duration: number, state?:"playing"|"paused"|"stopped") => void;
  settings?: PlaybackSettings;
  episodes?: MediaItem[];
  episodesLoading?: boolean;
  episodesError?: string;
  previous?: MediaItem;
  next?: MediaItem;
  onNext?: (item: MediaItem) => void;
}) {
  const failedRef = useRef(onFailed); failedRef.current = onFailed;
  const [playback, setPlayback] = useState<Playback | null>(null),
    [error, setError] = useState(""), [errorDetails, setErrorDetails] = useState(""),
    [loading, setLoading] = useState(true),
    [ended, setEnded] = useState(false),
    [countdown, setCountdown] = useState<number | null>(null),
    [autoplayCancelled, setAutoplayCancelled] = useState(false),
    [compatible, setCompatible] = useState(!!settings.compatibility), [resolveAttempt,setResolveAttempt]=useState(0),
    [autoRetries, setAutoRetries] = useState(0),
    [serverState, setServer] = useState<{ key: string; release: string; undecodable: string[] } | null>(null),
    [episodesOpen, setEpisodesOpen] = useState(false),
    [gate, setGate] = useState(() => !remoteOnly && passengerNoticeDue(globalThis.navigator?.userAgent || "")),
    [hideReminder, setHideReminder] = useState(false),
    [startPaused, setStartPaused] = useState(false);
  const titleKey = `${item.connectionId || item.source}:${item.type}:${item.id}`;
  const server = serverState?.key === titleKey ? serverState : null;
  const serverFallback = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null),
    nextCallback = useRef(onNext),
    progressCallback = useRef(onProgress),
    resumeRef = useRef(resume), resumeLoaded=useRef(false);
  const remoteReporter=useRef(onRemoteState);remoteReporter.current=onRemoteState;
  useEffect(() => { if (error) { mediaSource.setPlaying(false, false); failedRef.current?.(error); } }, [error]);
  useEffect(() => () => mediaSource.close(), []);
  useEffect(()=>{if(loading||error)remoteReporter.current?.({...idleRemotePlayback,phase:error?'error':'loading',fullscreen:remoteOnly,fullscreenLocked:remoteOnly});},[loading,error,remoteOnly]);
  useEffect(()=>{
    if(remoteOnly && ended && (!next || !autoPlayNext))onClose();
  },[remoteOnly,ended,next,autoPlayNext,onClose]);
  const getAudioContext = getPlaybackAudio;
  progressCallback.current = onProgress;
  nextCallback.current = onNext;
  useEffect(() => {
    if (
      !ended ||
      !["episode","video","movie","audio"].includes(item.type) ||
      !next ||
      !autoPlayNext ||
      autoplayCancelled
    ) {
      setCountdown(null);
      return;
    }
    let remaining = 5;
    setCountdown(remaining);
    const timer = window.setInterval(() => {
      remaining -= 1;
      setCountdown(remaining);
      if (remaining === 0) {
        window.clearInterval(timer);
        nextCallback.current?.(next);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [
    ended,
    item.type,
    next?.id,
    next?.connectionId,
    autoPlayNext,
    autoplayCancelled,
  ]);
  useEffect(() => {
    const d = dialog.current!;
    if (!docked) return retainPlayerDialog(d);
    d.show();
    return () => d.close();
  }, [docked]);
  const [dockControls, setDockControls] = useState(false);
  useEffect(() => { if (!dockControls) return; const timer = window.setTimeout(() => setDockControls(false), 3500); return () => window.clearTimeout(timer); }, [dockControls]);
  useEffect(() => { if (!docked) setDockControls(false); }, [docked]);
  useEffect(()=>{resumeRef.current=settings.startOver&&!linked?0:resume;resumeLoaded.current=false;setCompatible(!!settings.compatibility);setAutoRetries(0);serverFallback.current=false;},[item.id,item.connectionId,item.type,settings.compatibility,settings.startOver]);
  useEffect(() => {
    const controller = new AbortController();
    let dead = false;
    setLoading(true);
    setError(""); setErrorDetails("");
    setEnded(false);
    setAutoplayCancelled(false);
    setPlayback(null);

    (async () => {
      try {
        const choice = {...settings,compatibility:compatible};
        if (server) {
          await releasePlayback(server.release);
          await markUndecodable(server.undecodable).catch(() => {});
        }
        let p = await resolvePlayback(item,choice,controller.signal,undefined,server?{start:resumeRef.current}:undefined);
        const vod = serverVod(p);
        if (!server && vod && resumeRef.current > vod.start + 5) {
          await releasePlayback(p.url);
          p = await resolvePlayback(item,choice,controller.signal,undefined,{start:resumeRef.current});
        }
        if (!dead&&!resumeLoaded.current) {
          if (settings.startOver) resumeRef.current=0;
          else if (p.resumeSeconds!==undefined && !linked) resumeRef.current=p.resumeSeconds;
          resumeLoaded.current=true;
        }
        if (!dead) { setPlayback(p); setLoading(false); }
      } catch (e) {
        if (!dead && server) { setServer(null); return; }
        if (!dead) {
          setError(errorMessage(e));
          setLoading(false);
        }
      }
    })();
    return () => { dead = true; controller.abort(); };
  }, [item.id, item.connectionId, item.playbackUrl, compatible, resolveAttempt, settings.audioTrackId, settings.qualityId, settings.subtitleTrackId, settings.sourceId, server]);
  const routeToServer = (current: Playback, seconds: number, fallback: boolean, undecodable: string[] = []) => {
    if (fallback && serverFallback.current) return false;
    if (fallback) serverFallback.current = true;
    resumeRef.current = seconds;
    setServer({ key: titleKey, release: current.url, undecodable });
    return true;
  };
  const still = !remoteOnly && (item.backdrop || item.poster) ? <img src={item.backdrop || item.poster} alt="" /> : null;
  const closeButton = <button type="button" className="zs-x" aria-label="Close player" title="Close player" onClick={onClose}><i><X aria-hidden="true" /></i></button>;
  const heading = [artTitle(item), episodeLabel(item)].filter(Boolean).join(' · ');
  const passengers = gate && !remoteOnly && !error;
  const nextLabel = item.type === "episode" ? "Next episode" : "Next video";
  const passengerChoice = (paused: boolean) => {
    beginPlaybackGesture();
    mediaSource.setPlaying(!paused);
    if (hideReminder) writeScreenPreferences({ showPassengerReminder: false });
    markPassengerNoticeShown();
    setStartPaused(paused); setGate(false);
  };
  const view = (
    <dialog
      ref={dialog}
      className={`player-modal ${remoteOnly?"rear-player":""}${docked?" docked":""}`}
      aria-label={`Playing ${item.title}`}
      onCancel={event=>{if(remoteOnly)event.preventDefault();else onClose();}}
    >
      <div className="player-shell">
        <div className="video-stage canvas-stage">
          {loading && !error && !passengers && (remoteOnly ? <div className="player-loading"><LoaderCircle size={35} className="spin" /><span>Getting your video ready</span></div> : <div className="pl-gate pl-dark tp">
            {still}
            <div className="pl-top">{closeButton}</div>
            <div className="player-loading"><LoaderCircle size={35} className="spin" /><span>Getting your video ready</span></div>
          </div>)}
          {playback?.type === 'external' ? <div className="pl-gate pl-dark tp">
            {still}
            {!remoteOnly && <div className="pl-top">{closeButton}</div>}
            <p className="pl-status">This source can’t send a stream TesPlay can play. Choose another title.</p>
          </div> : (
            playback && !passengers && <TesPlayer onRemoteState={onRemoteState} remoteOnly={remoteOnly}
              key={`${item.connectionId || item.source}:${item.type}:${item.id}`}
              playback={playback}
              item={item}
              resume={resumeRef.current}
              getAudioContext={getAudioContext}
              autoStart={!startPaused}
              plexCompatibility={compatible}
              canTranscode={canTranscode}
              onCompatibilityChange={setCompatible}
              onRetry={automatic=>{setAutoRetries(n=>automatic?n+1:0);setResolveAttempt(n=>n+1);}}
              autoRetries={autoRetries}
              onServerRoute={(seconds, fallback, undecodable) => routeToServer(playback, seconds, fallback, undecodable)}
              previous={previous} next={next} onNavigate={onNext}
              onClose={remoteOnly ? undefined : onClose}
              onEpisodes={!remoteOnly && item.type === 'episode' && (episodesLoading || !!episodesError || (episodes.length > 0 && !!onNext)) ? () => setEpisodesOpen(true) : undefined}
              onProgress={(seconds, duration, state) => {
                resumeRef.current=seconds;
                progressCallback.current?.(item, Math.min(seconds, 604800), Math.min(duration, 604800),state);
              }}
              onPlaying={(steady = true) => { setEnded(false); if (steady) setAutoRetries(0); setStartPaused(false); }}
              onEnded={() => setEnded(true)}
              onError={(message, details = '')=>{
                setError(message);setErrorDetails(details);
                if(!message)return;
                setPlayback(null);
              }}
            >
              {!remoteOnly && ended && next && onNext && <section className="pl-upnext glass-strong pl-dark tp" aria-label="Up next">
                <span role="status">{countdown !== null ? `${nextLabel} in ${countdown} s` : nextLabel}</span>
                <b>{next.title}</b>
                <div>
                  <Button variant="primary" onClick={() => onNext(next)}><SkipForward aria-hidden="true" />Play now</Button>
                  {countdown !== null && <Button onClick={() => setAutoplayCancelled(true)}>Stay here</Button>}
                </div>
              </section>}
            </TesPlayer>
          )}
          {passengers && <div className="pl-gate pl-dark tp">
            {still}
            <section className="pl-card glass-strong" role="alertdialog" aria-labelledby="pl-passenger-title" aria-describedby="pl-passenger-body">
              <div className="zs-hd">{closeButton}<p>{heading}</p><span aria-hidden="true" /></div>
              <div className="pl-card-body">
                <div className="pl-card-icon"><Users aria-hidden="true" /></div>
                <h2 id="pl-passenger-title">For passengers only</h2>
                <p className="zs-text" id="pl-passenger-body">TesPlay keeps playing after the car leaves Park so passengers can watch. The driver must not watch or operate it. Some places ban any video the driver can see.</p>
                <div className="zs-group"><div className="ps-row"><span className="ps-lbl">Don’t show again on this screen</span><Switch label="Don’t show again on this screen" checked={hideReminder} onChange={setHideReminder} /></div></div>
                <div className="pl-card-actions split">
                  <Button variant="primary" onClick={() => passengerChoice(false)}><Play aria-hidden="true" />Play for passengers</Button>
                  <Button onClick={() => passengerChoice(true)}><Pause aria-hidden="true" />Pause until parked</Button>
                </div>
                <p className="zs-small">Turn this reminder on or off any time in Settings › Screen and car › Show passenger reminder</p>
              </div>
            </section>
          </div>}
        </div>
        {error && (remoteOnly ? (
          <div className="player-error" role="alert">
            <span>{error} Choose another title on your phone.</span>
          </div>
        ) : <div className="pl-gate pl-dark tp">
          {still}
          <section className="pl-card glass-strong" role="alert" aria-labelledby="pl-error-title">
            <div className="zs-hd">{closeButton}<p>{heading}</p><span aria-hidden="true" /></div>
            <div className="pl-card-body">
              <div className="pl-card-icon"><TriangleAlert aria-hidden="true" /></div>
              <h2 id="pl-error-title">{artTitle(item)} can’t play right now</h2>
              <p className="zs-text">{error}</p>
              {(server || errorDetails) && <p className="zs-small">{[server ? 'TesPlay already tried through the server' : '', errorDetails].filter(Boolean).join(' · ')}</p>}
              <div className="pl-card-actions">
                {!playback && <Button variant="primary" onClick={()=>{setAutoRetries(0);setResolveAttempt(n=>n+1);}}><RotateCw aria-hidden="true" />Try again</Button>}
                {!playback && canTranscode && !compatible && <Button onClick={()=>{setAutoRetries(0);setCompatible(true);}}>Try compatibility mode</Button>}
                <Button onClick={onClose}>{item.type === 'live' ? 'Choose another channel' : 'Choose another title'}</Button>
              </div>
            </div>
          </section>
        </div>)}
      </div>
      {episodesOpen && <Sheet title="Episodes" onClose={() => setEpisodesOpen(false)}>
        {episodesLoading ? <p role="status">Loading seasons and episodes…</p> : episodesError ? <p>{episodesError}</p> : onNext && <PlayerEpisodes items={episodes} current={item} onSelect={episode => { setEpisodesOpen(false); onNext(episode); }} />}
      </Sheet>}
      {docked && <>
        <button type="button" className="pl-docktap" aria-label={dockControls ? "Hide controls" : `Show controls for ${item.title}`} onClick={() => setDockControls(shown => !shown)} />
        {dockControls && <div className="pl-dockbar">
          <button type="button" className="tp-btn glass tp-round" aria-label="Full screen" title="Full screen" onClick={() => onExpand?.()}><Maximize aria-hidden="true" /></button>
        </div>}
      </>}
    </dialog>
  );
  return dock ? createPortal(view, dock) : view;
}
