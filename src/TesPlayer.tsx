import { remotePlayback, type RemotePlayback } from './remote-state';
import {playbackBufferLimits} from './playback-buffer-limits';
import { api, clearMediaError, errorMessage, recentMediaError, tesPlayFetch } from './api';
import { downloadOnlineSubtitle, fileHash, languageName, searchOnlineSubtitles, type OnlineSubtitle } from './online-subtitles';
import LiveIndicator from "./LiveIndicator";
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { LoaderCircle, Radio, ChevronRight, ChevronLeft, Check, X, Maximize, Minimize, Volume2, VolumeX, MessageSquareText, Ellipsis, SkipForward, SkipBack, Gauge, Signal, Languages, Captions, Scaling, RotateCw, ListVideo, ListEnd, Activity, Minus, Plus, FastForward, Car, Server, Search, Upload, ClipboardPaste } from 'lucide-react';
import { Button, Sheet, Switch } from './design/ui';
import { artTitle, episodeLabel, itemLine, mediaLine } from './home-rows';
import { languageFlag, languageKey, languageLabel } from './language-flags';
import useScreenPreferences from './useScreenPreferences';
import useSponsorSegments from './sponsor-segments';
import './player.css';
import { createTesPlayerEngine, loadSubtitleResource, parseSubtitles, activeCuesAt } from '@canvas-stream-player/player';
import { subtitleFileLanguage, subtitleText } from '../shared/subtitle-text.js';
import { DEFAULT_PLAYER_POLICY } from '@canvas-stream-player/contracts';
import type { PlayerEngine, PlayerSnapshot, PlayerCommand, PlayerSubtitleCue } from '@canvas-stream-player/contracts';
import type { MediaItem, Playback, PlayerPreferences, SkipSegment } from './types';
import { defaultPlayerPreferences, preferredSubtitleTrack } from './player-preferences';
import { createTesPlayAdapter, TesPlaySourceError } from './tesplayer-adapter';
import {startPlexPlaybackHeartbeat} from './plex-playback-heartbeat';
import { mediaAddress, releasePlayback, resolvePlayback, serverSeek, serverVod, titleSnapshot } from './playback-selection';
import { mediaServerNames } from './media-servers';
import { codecKey, mediaCapabilities, screenInfo, warmPlayer } from './screen-capabilities';
import { failureStep, nativeFallbackUrl, sourceReachable } from './native-fallback';
import { mediaInfo, mediaSource } from './media-source';
import { isTeslaBrowser } from './rear-screen';
import Seeker from './Seeker';
import { linkedScreens } from './linked-screens';
import type { LinkedReading } from './linked-sync';
import { LinkedNote, LinkedScreensPanel, LinkedScreensRow, useLinkedPort } from './LinkedScreens';
import { EmbeddedSubtitles, type EmbeddedCueStore } from './matroska-subtitles';
import { clampSubtitleDelay, subtitleBackgroundNames, subtitleColorNames, subtitleDelayLabel, subtitleSizeNames, subtitleStyle, SUBTITLE_DELAY_STEP } from './subtitle-display';
import { SUBTITLE_BACKGROUNDS, SUBTITLE_COLORS, SUBTITLE_SIZES } from './screen-preferences';
import { activeSkip, beforeCredits } from './skip-segments';

const INITIAL_MESSAGE = 'Press play to begin';
const STEADY_SECONDS = 15;
if (typeof requestIdleCallback === 'function') requestIdleCallback(() => void warmPlayer()); else setTimeout(() => void warmPlayer(), 200);
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const SERVER_FIXABLE = ['DECODE_FAILED', 'CODEC_UNSUPPORTED'];
const SKIP_LABELS = { intro: 'Skip Intro', credits: 'Skip credits', sponsor: 'Skip sponsor' };
const CODEC_NAMES: Record<string, string> = { h264: 'H.264', hevc: 'HEVC', av1: 'AV1', vp9: 'VP9', ac3: 'Dolby Digital', eac3: 'Dolby Digital Plus', dts: 'DTS' };
export default function TesPlayer({ playback, item, resume, plexCompatibility, canTranscode, onCompatibilityChange, onRetry, autoRetries = 0, onServerRoute, getAudioContext, autoStart, onProgress, onEnded, onPlaying, onError, onRemoteState, previous, next, onNavigate, remoteOnly = false, onClose, onEpisodes, children }: {
  playback: Playback; item: MediaItem; resume: number; plexCompatibility: boolean; canTranscode: boolean; onCompatibilityChange:(value:boolean)=>void;
  onRetry:(automatic:boolean)=>void; autoRetries?: number;
  onServerRoute?:(seconds:number,fallback:boolean,undecodable:string[])=>boolean;
  getAudioContext: () => AudioContext | undefined; autoStart: boolean;
  onRemoteState?: (state:RemotePlayback)=>void;
  remoteOnly?: boolean;
  previous?:MediaItem; next?:MediaItem; onNavigate?:(item:MediaItem)=>void;
  onClose?:()=>void; onEpisodes?:()=>void; children?:ReactNode;
  onProgress: (seconds: number, duration: number, state?:"playing"|"paused"|"stopped") => void; onEnded: () => void; onPlaying: (steady?: boolean) => void; onError: (message: string, details?: string) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<PlayerEngine | null>(null);
  const [snapshot, setSnapshot] = useState<PlayerSnapshot | null>(null);
  const [message, setMessage] = useState(INITIAL_MESSAGE);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const retries=useRef(autoRetries), retryPending=useRef(false), retryTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined), lastPosition=useRef(resume),lastDuration=useRef(0);
  const freshRetry=useRef(onRetry);freshRetry.current=onRetry;retries.current=autoRetries;
  const serverRoute=useRef(onServerRoute);serverRoute.current=onServerRoute;
  const intent=useRef(false);
  const setIntent=(playing:boolean)=>{intent.current=playing;mediaSource.setPlaying(playing,!nativeOn.current);};
  const followPhase=(phase:string)=>{const playing=phase==='playing';if(playing!==intent.current&&['playing','paused','ended','stopped'].includes(phase))setIntent(playing);};
  const rerouting=useRef(false);
  const vod=serverVod(playback);
  const reroute=(seconds:number,fallback:boolean,undecodable:string[]=[])=>{
    if(rerouting.current)return true;
    if(!serverRoute.current?.(seconds,fallback,undecodable))return false;
    rerouting.current=true;setBusy(true);setMessage('Getting your stream ready');return true;
  };
  const seekTo=(seconds:number)=>{
    const player=engine.current;if(!player)return Promise.resolve();
    if(!vod)return player.dispatch({type:'seek',positionSeconds:seconds});
    const target=serverSeek(player.getSnapshot(),vod,seconds);
    if('engine' in target)return player.dispatch({type:'seek',positionSeconds:target.engine});
    reroute(target.restart,false);return Promise.resolve();
  };
  const seekRun=useRef<{goal:number;resume:boolean}|null>(null);
  const requestSeek=async(goal:number)=>{
    const player=engine.current;if(!player)return;
    setScrub(goal);
    if(seekRun.current){seekRun.current.goal=goal;return;}
    const run=seekRun.current={goal,resume:intent.current};
    const current=()=>seekRun.current===run&&engine.current===player;
    try{
      for(let done:number|null=null;current()&&done!==run.goal;){
        const target:number=run.goal;
        if(vod&&'restart' in serverSeek(player.getSnapshot(),vod,target)){await wait(600);if(!current()||run.goal!==target)continue;}
        await seekTo(target);
        done=target;
      }
      if(current()&&!rerouting.current){
        const {phase}=player.getSnapshot();
        if(run.resume&&phase==='paused')await player.dispatch({type:'play'});
        if(!run.resume&&(phase==='playing'||phase==='stalled'))await player.dispatch({type:'pause'});
      }
    }finally{if(seekRun.current===run){seekRun.current=null;setScrub(null);if(!rerouting.current)followPhase(player.getSnapshot().phase);}}
  };
  const restartOnResume=()=>{
    const player=engine.current;if(!vod||!player)return false;
    const raw=player.getSnapshot();if(raw.phase!=='paused')return false;
    const target=serverSeek(raw,vod,vod.start+raw.positionSeconds);
    return 'restart' in target && reroute(target.restart,false);
  };
  const [panel,setPanel]=useState<null|'linked'|'more'|'size'|'speed'|'av'|'audio'|'source'|'online'|'look'>(null);
  const [subtitleQuery,setSubtitleQuery]=useState('');
  const [openLanguage,setOpenLanguage]=useState<string|null>(null);
  const [screen,setScreen]=useScreenPreferences();
  const subtitlePreferences=useRef<PlayerPreferences>(defaultPlayerPreferences);
  useEffect(()=>()=>clearTimeout(retryTimer.current),[]);
  const [scrub, setScrub] = useState<number | null>(null);
  const [seekHeld, setSeekHeld] = useState(false);
  const [localCues, setLocalCues] = useState<PlayerSubtitleCue[]>([]);
  const [localCaptions, setLocalCaptions] = useState(false);
  const fileHashes = useRef<{ url: string; hash: Promise<string | null> }>({ url: '', hash: Promise.resolve(null) });
  const localCaptionsOn = useRef(false); localCaptionsOn.current = localCaptions;
  const [online, setOnline] = useState<{ results?: OnlineSubtitle[]; error?: string; picking?: number }>({});
  const [onlineCues, setOnlineCues] = useState<{ cues: PlayerSubtitleCue[]; label: string } | null>(null);
  const [subtitleDelay, setSubtitleDelay] = useState(0);
  const [refusedCaptions, setRefusedCaptions] = useState<string[]>([]);
  const youtube = playback.provider === 'youtube';
  const [shiftedCues, setShiftedCues] = useState<{ trackId: string; cues: PlayerSubtitleCue[] | null } | null>(null);
  const [embedded, setEmbedded] = useState<EmbeddedCueStore | null>(null);
  const [embeddedTrack, setEmbeddedTrack] = useState<number | null>(null);
  const [, setEmbeddedVersion] = useState(0);
  const embeddedNow = useRef<{ store: EmbeddedCueStore | null; track: number | null }>({ store: null, track: null }); embeddedNow.current = { store: embedded, track: embeddedTrack };
  const holdTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), heldRate = useRef<number | null>(null), lastHold = useRef(0);
  const [holding, setHolding] = useState(false);
  const skipped = useRef(new Set<string>()), skipFocused = useRef(false), skipNoteTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [skipNote, setSkipNote] = useState(false);
  useEffect(() => () => clearTimeout(skipNoteTimer.current), []);
  const surface=useRef<HTMLDivElement>(null);
  const [fullscreen,setFullscreen]=useState(false),[immersive,setImmersive]=useState(false),[pasteCaptions,setPasteCaptions]=useState(false),[captionText,setCaptionText]=useState('');
  const [,setStatsTick]=useState(0),[screenProfile,setScreenProfile]=useState('');
  useEffect(()=>{if(!screen.showStats||remoteOnly)return;void screenInfo()?.then(info=>setScreenProfile([info.effectiveProfile==='newer'?'Newer car':info.effectiveProfile==='older'?'Older car':'',info.capabilities?.webglRenderer].filter(Boolean).join(' · '))).catch(()=>{});const id=window.setInterval(()=>setStatsTick(n=>n+1),1000);return()=>window.clearInterval(id);},[screen.showStats,remoteOnly]);
  const [controlsVisible,setControlsVisible]=useState(true),[seekFeedback,setSeekFeedback]=useState<{side:'left'|'right';seconds:number;key:number}|null>(null);
  const hideTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined),feedbackTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined),lastTap=useRef<{time:number;side:string}>({time:0,side:''}),lastTouchSeek=useRef(0);
  const reveal=()=>{setControlsVisible(true);clearTimeout(hideTimer.current);hideTimer.current=setTimeout(()=>setControlsVisible(false),2500);};
  useEffect(()=>{const changed=()=>setFullscreen(document.fullscreenElement===surface.current);document.addEventListener('fullscreenchange',changed);return()=>{document.removeEventListener('fullscreenchange',changed);clearTimeout(hideTimer.current);clearTimeout(feedbackTimer.current);};},[]);
  useEffect(()=>{if(snapshot?.phase==='playing')reveal();},[snapshot?.phase]);
  const toggleFullscreen=()=>{
    if(remoteOnly)return;
    if(immersive){setImmersive(false);return;}
    if(document.fullscreenElement){void document.exitFullscreen().catch(()=>setImmersive(false));return;}
    if(surface.current?.requestFullscreen)void surface.current.requestFullscreen().catch(()=>setImmersive(true));
    else setImmersive(true);
    reveal();
  };
  useEffect(()=>{const remote=(e:Event)=>{if((e as CustomEvent).detail.command==='fullscreen')toggleFullscreen();};window.addEventListener('aperture:remote',remote);return()=>window.removeEventListener('aperture:remote',remote);},[immersive,remoteOnly]);
  const remoteReporter = useRef(onRemoteState); remoteReporter.current = onRemoteState;
  useEffect(()=>{const state=remotePlayback(snapshot, remoteOnly || fullscreen || immersive, localCaptions || embeddedTrack !== null, localCues.length > 0 || !!embedded, remoteOnly, subtitleDelay);remoteReporter.current?.(failed?{...state,phase:"error"}:state);},[snapshot,fullscreen,immersive,remoteOnly,localCaptions,localCues.length,failed,embedded,embeddedTrack,subtitleDelay]);
  useEffect(()=>{
    const remote=(event:Event)=>{
      const { command, value } = (event as CustomEvent<{ command: string; value?: number }>).detail;
      if (command === 'subtitle-delay') { setSubtitleDelay(clampSubtitleDelay(value ?? 0)); return; }
      if (command !== 'captions') return;
      const state=engine.current?.getSnapshot(), { store, track } = embeddedNow.current;
      if (track !== null) setEmbeddedTrack(null);
      else if (store && !state?.selectedSubtitleTrackId && !localCaptionsOn.current) setEmbeddedTrack((preferredSubtitleTrack(store.header.tracks, { ...subtitlePreferences.current, subtitlesEnabled: true }) || store.header.tracks[0]).number);
      else if (state?.subtitleTracks.length) {
        const trackId=state.selectedSubtitleTrackId ? null : state.subtitleTracks[0].id;
        void engine.current?.dispatch({type:'select-subtitle-track',trackId}).catch(error);
      } else if (localCues.length) setLocalCaptions(value=>!value);
    };
    window.addEventListener('aperture:remote',remote);
    return ()=>window.removeEventListener('aperture:remote',remote);
  },[localCues.length]);
  const playing = useRef(onPlaying); playing.current = onPlaying;
  const progress = useRef(onProgress), ended = useRef(onEnded), reportError = useRef(onError);
  progress.current = onProgress; ended.current = onEnded; reportError.current = onError;
  const setupQueue = useRef<Promise<void>>(Promise.resolve());
  const options = useRef({ resume, item, plexCompatibility });
  options.current = { resume, item, plexCompatibility };
  const [nativeUrl,setNativeUrl]=useState<string|null>(null);
  const fallback:'native'|null=nativeUrl?'native':null;
  const nativeVideo=useRef<HTMLVideoElement>(null),nativeOn=useRef(false),nativePending=useRef(false),nativeFailure=useRef({text:'',detail:''}),codecRefused=useRef<false|'sound'|'picture'>(false),setupSignal=useRef<AbortSignal|null>(null);
  const canPlayType=(type:string)=>document.createElement('video').canPlayType(type);
  const showFailure=(text:string,detail='')=>{setMessage(text);setFailed(true);setBusy(false);reportError.current(text,detail);};
  const tryNative=async(text:string,detail:string,codecs:{videoCodec?:string|null;audioCodec?:string|null}={})=>{
    const signal=setupSignal.current;
    if(!signal||signal.aborted)return;
    nativePending.current=true;setBusy(true);setMessage('Trying another way to play this');
    let url:string|null=null,source=playback;
    try{
      if(playback.route==='server'){
        await releasePlayback(playback.url);
        source=await resolvePlayback(item,playback.settings||{},signal,playback.defaults,{start:0,route:'browser'});
        const {url:ticket}=source;
        if(signal.aborted){void releasePlayback(ticket);return;}
        signal.addEventListener('abort',()=>void releasePlayback(ticket),{once:true});
      }
      url=nativeFallbackUrl(source,source===playback?codecs:{},canPlayType);
      if(url&&!await sourceReachable(url,location.href,signal,tesPlayFetch))url=null;
    }catch{url=null;}
    if(signal.aborted)return;
    nativePending.current=false;
    if(!url){showFailure(text,detail);return;}
    setIntent(false);nativeOn.current=true;nativeFailure.current={text,detail};
    const old=engine.current;engine.current=null;void old?.destroy().catch(()=>{});
    startPlexPlaybackHeartbeat(source,signal,()=>nativeOn.current);
    setNativeUrl(url);setFailed(false);setBusy(false);setMessage('');
  };
  const nativeFailed=()=>{
    if(!nativeOn.current)return;
    nativeOn.current=false;setNativeUrl(null);
    showFailure(nativeFailure.current.text,nativeFailure.current.detail);
  };
  useEffect(()=>{
    if(!nativeUrl)return;
    const from=lastPosition.current;
    const save=(state:'playing'|'stopped')=>{if(lastPosition.current>0)progress.current(lastPosition.current,lastDuration.current,state);};
    const interval=window.setInterval(()=>{if(nativeVideo.current?.paused===false)save('playing');},10000);
    const leaving=()=>save('stopped');
    window.addEventListener('pagehide',leaving);
    const tesla=isTeslaBrowser(navigator.userAgent);
    const watchdog=window.setTimeout(()=>{const video=nativeVideo.current;if(tesla?(video?.currentTime??0)<from+0.5:!video?.readyState)nativeFailed();},tesla?15000:30000);
    return()=>{window.clearInterval(interval);window.clearTimeout(watchdog);window.removeEventListener('pagehide',leaving);save('stopped');};
  },[nativeUrl]);
  const error = (reason: unknown) => {
    const typed = reason as { code?: string; message?: string; cause?: unknown; safeCause?: string | null };
    const unavailable = reason instanceof Error && reason.message === 'Canvas playback is unavailable.';
    if (rerouting.current || nativeOn.current || nativePending.current || retryPending.current || typed?.code === 'STALE_OPERATION' || (reason instanceof DOMException && reason.name === 'AbortError')) return;
    if (playback.route === 'browser' && SERVER_FIXABLE.includes(typed?.code || '')) {
      const failed = engine.current?.getSnapshot().diagnostics;
      const undecodable = [codecKey(failed?.videoCodec), codecKey(failed?.audioCodec)].filter((key): key is string => !!key && !['h264','aac','mp3'].includes(key));
      if (reroute(lastPosition.current, true, undecodable)) return;
    }
    const stats = engine.current?.getSnapshot().diagnostics;
    const cause = typeof typed?.cause === 'string' ? typed.cause : typed?.safeCause;
    const details = typed?.code ? [typed.message, cause, stats?.videoCodec, stats?.audioCodec, stats?.codedWidth && stats.codedHeight ? `${stats.codedWidth}×${stats.codedHeight}` : ''].filter(Boolean).join(' · ') : '';
    const server = typed?.code ? recentMediaError() : null;
    const refused = playback.directPlay ? codecRefused.current : false;
    const codecName = CODEC_NAMES[codecKey(refused === 'sound' ? stats?.audioCodec : stats?.videoCodec) || ''];
    const text = refused ? `This screen can’t play this file’s ${codecName ? `${codecName} ` : ''}${refused}, and “Direct Play only” stops ${mediaServerNames[playback.provider || ''] || 'the server'} from converting it. You can change that in Settings › Playback.` : reason instanceof TesPlaySourceError ? reason.message : unavailable ? 'This browser can’t play video in TesPlay. Update it, or use a browser with WebCodecs.' : typed?.code ? `${server ? `${server.replace(/\.?$/, '.')} ` : SERVER_FIXABLE.includes(typed.code) ? 'This screen can’t decode this video. ' : 'The stream stopped and didn’t come back. '}${canTranscode && !playback.directPlay ? 'Try again, or try compatibility mode.' : 'Try again, or choose something else.'}` : 'This source didn’t play. Check that it’s online, then try again.';
    const detail = typed?.code ? `${typed.code}${details ? ` · ${details}` : ''}` : '';
    const playable = !remoteOnly && (playback.route === 'server' || !!nativeFallbackUrl(playback, stats ?? {}, canPlayType));
    const step = failureStep({ code: typed?.code, undecodable: unavailable || !!codecRefused.current || (playback.route === 'server' && reason instanceof TesPlaySourceError), retries: retries.current, playable });
    if (step === 'native') { void tryNative(text, detail, stats); return; }
    if (step === 'retry' && !refused) {
      retryPending.current=true;
      progress.current(lastPosition.current,lastDuration.current);setBusy(true);setMessage('Reconnecting to your stream');
      retryTimer.current=setTimeout(()=>freshRetry.current(true),750);return;
    }
    showFailure(text, detail);
  };
  useEffect(() => {
    const controller = new AbortController();
    let active: PlayerEngine | null = null;
    let unsubscribe = () => {};
    let didPlay = false;
    let didComplete = false;
    let lastSavedPhase = '';
    let steadyFrom: number | null = null;
    retryPending.current=false;rerouting.current=false;clearMediaError();
    setupSignal.current=controller.signal;codecRefused.current=false;nativeOn.current=false;nativePending.current=false;setNativeUrl(null);
    seekRun.current=null;setScrub(null);
    setSnapshot(null); setBusy(true); setFailed(false); setMessage('Getting your stream ready');
    setLocalCues([]); setLocalCaptions(false);
    setSubtitleDelay(0); setShiftedCues(null); setEmbedded(null); setEmbeddedTrack(null);
    clearTimeout(holdTimer.current); heldRate.current = null; setHolding(false);
    let stopCues = () => {};
    const embeddedSubtitles = playback.type === 'video' && !vod && (playback.streamKind ?? 'direct-file') === 'direct-file' && !(playback.provider && mediaServerNames[playback.provider] && playback.subtitles?.length)
      ? new EmbeddedSubtitles(store => {
        if (controller.signal.aborted) return;
        setEmbedded(store);
        stopCues = store.subscribe(() => setEmbeddedVersion(version => version + 1));
      }) : null;
    const view = (state: PlayerSnapshot) => titleSnapshot(state, vod);
    const save = (completed = false, stopped = false) => {
      if (!active || !didPlay || didComplete || nativeOn.current || rerouting.current) return;
      const state = view(active.getSnapshot());
      if (!completed && !stopped && !['playing','paused','stalled'].includes(state.phase)) return;
      const duration = state.durationSeconds || 0;
      progress.current(completed && duration ? duration : state.positionSeconds, duration, completed||stopped?'stopped':state.phase==='ended'||state.phase==='error'?'stopped':state.phase==='paused'?'paused':'playing');
      if (completed) didComplete = true;
    };
    const task = setupQueue.current.then(async () => {
      if (controller.signal.aborted) return;
      try {
        const [capabilities,preferences] = await Promise.all([mediaCapabilities(),playback.defaults || api<PlayerPreferences>('/player/preferences',undefined,undefined,controller.signal).catch(()=>subtitlePreferences.current)]);
        subtitlePreferences.current=preferences;
        if (controller.signal.aborted) return;
        if (!capabilities.canvas2d || (playback.type !== 'audio' && !capabilities.webCodecs.videoDecoder)) throw new Error('Canvas playback is unavailable.');
        const adapter = await createTesPlayAdapter(playback, options.current.item, controller.signal, options.current.plexCompatibility, embeddedSubtitles);
        if (controller.signal.aborted || !canvas.current) return;
        const audioContext = getAudioContext();
        active = createTesPlayerEngine({ canvas: canvas.current, capabilities, services: adapter.services, audioContext, dependencies: { fetch: youtube ? (input, init) => adapter.fetch(input, init).then(response => { const refused = response.headers.get('x-tesplay-captions') === 'unavailable', url = mediaAddress(input); setRefusedCaptions(urls => refused === urls.includes(url) ? urls : refused ? [...urls, url] : urls.filter(other => other !== url)); return response; }) : adapter.fetch }, endLiveAtStreamEnd: !!vod,
          policy: { ...DEFAULT_PLAYER_POLICY, ...playbackBufferLimits(navigator.userAgent), directProbeTimeoutMs: 10000, progressTimeoutMs: 30000, softStallMs: 30000, hardStallMs: 90000, startupTimeoutMs: { direct: 30000, provider: 60000, compatibility: 120000 } },
        });
        engine.current = active;
        unsubscribe = active.subscribe((event) => {
          if (controller.signal.aborted || rerouting.current) return;
          if (event.type === 'compatibility-requested' && playback.route === 'browser') {
            const stats = active?.getSnapshot().diagnostics;
            const key = codecKey(event.mode === 'audio-only' ? stats?.audioCodec : stats?.videoCodec);
            if (reroute(lastPosition.current, true, key ? [key] : [])) return;
          }
          if (event.type === 'state') {
            const state = view(event.snapshot);
            setSnapshot(state);
            if(state.phase==='playing'||state.phase==='paused'){lastPosition.current=state.positionSeconds;lastDuration.current=state.durationSeconds||lastDuration.current;}
            if(state.phase==='error')return;
            setBusy(['loading', 'seeking', 'stalled'].includes(state.phase));
            if (state.phase === 'playing') { didPlay = true; setFailed(false); if (lastSavedPhase !== 'playing') {didComplete=false;steadyFrom=state.positionSeconds;playing.current(false);save();} else if (steadyFrom !== null && state.positionSeconds - steadyFrom >= STEADY_SECONDS) {steadyFrom=null;playing.current(true);} reportError.current(''); }
            if (!seekRun.current) followPhase(state.phase);
            if (state.phase === 'paused' && lastSavedPhase !== 'paused') save();
            lastSavedPhase = state.phase;
            setMessage(state.phase === 'stalled' ? 'Loading more of your stream' : state.phase === 'seeking' ? 'Finding your place' : state.phase === 'loading' ? 'Getting your stream ready' : state.phase === 'ended' ? 'Finished' : state.phase === 'paused' ? 'Paused' : INITIAL_MESSAGE);
          }
          if (event.type === 'error') error(event.error);
          if (event.type === 'ended') { save(true); ended.current(); }
          if (event.type === 'audio-unlock-required') { setIntent(false); setMessage('Press play to enable sound'); setBusy(false); }
          if (event.type === 'compatibility-requested') {
            codecRefused.current = event.mode === 'audio-only' ? 'sound' : 'picture';
            if (playback.directPlay) { error({ code: 'CODEC_UNSUPPORTED', message: event.reason }); return; }
          }
          if (event.type === 'state' && event.snapshot.phase === 'playing') codecRefused.current = false;
        });
        const resumeAt = vod ? options.current.resume - vod.start : options.current.resume;
        const requestedSubtitle = playback.settings?.subtitleTrackId;
        const embeddedStore = embeddedSubtitles?.store;
        const builtIn = embeddedStore && (!requestedSubtitle || requestedSubtitle === 'default') ? preferredSubtitleTrack(embeddedStore.header.tracks.filter(track => !track.forced), preferences) : undefined;
        if (builtIn) setEmbeddedTrack(builtIn.number);
        await active.load({ session: adapter.session, resumePositionSeconds: resumeAt > (vod ? 1 : 0) ? resumeAt : null, autoplay: autoStart && !linkedScreens.waitsPaused, startAtLiveEdge: adapter.session.isLive && !vod, preferredQualityId: adapter.session.selectedQualityId ?? null, preferredAudioTrackId: adapter.session.selectedAudioTrackId ?? null, preferredSubtitleTrackId: builtIn ? null : playback.settings?.subtitleTrackId && playback.settings.subtitleTrackId !== 'default' ? playback.settings.subtitleTrackId==='off'?null:adapter.session.subtitles.find(t=>t.id===playback.settings?.subtitleTrackId)?.id||null : preferredSubtitleTrack(adapter.session.subtitles,preferences)?.id || null, signedAvOffsetMs: 0 }, controller.signal);
        adapter.releaseUnused();
        startPlexPlaybackHeartbeat(playback, controller.signal, () => !!active && ['ready','playing','paused','seeking','stalled'].includes(active.getSnapshot().phase));
        if (!controller.signal.aborted) { setBusy(false); if(active.getSnapshot().phase!=='playing')setMessage(INITIAL_MESSAGE); }
      } catch (reason) { if (!controller.signal.aborted) error(reason); }
    });
    setupQueue.current = task.catch(() => {});
    const interval = window.setInterval(()=>save(), 10000);
    const beforeLeaving = () => save(false,true);
    const hidden = () => { if (document.visibilityState === 'hidden') save(); };
    const remote = (event: Event) => {
      const { command, value, linked } = (event as CustomEvent<{ command: string; value?: number; linked?: boolean }>).detail;
      if (!active || (!linked && linkedScreens.steer(command, value))) return;
      const state = view(active.getSnapshot());
      if (state.isLive && (command === 'seek' || command === 'seek-to')) return;
      if (seekRun.current && (command === 'play' || command === 'pause')) { seekRun.current.resume = command === 'play'; return; }
      if (command === 'play' && state.audioTracks.length > 0 && !state.audioUnlocked) { setMessage('Enable playback on this screen'); return; }
      if (command === 'play' && state.phase === 'ended') void seekTo(state.seekableStartSeconds || 0).then(()=>active?.dispatch({type:'play'})).catch(error);
      else if (command === 'play' && restartOnResume()) return;
      else if (command === 'play' || command === 'pause') void active.dispatch({ type: command }).catch(error);
      if (command === 'seek') void requestSeek(Math.max(state.seekableStartSeconds || 0, Math.min(state.seekableEndSeconds ?? Infinity, (seekRun.current?.goal ?? state.positionSeconds) + (value || 0)))).catch(error);
      if (command === 'seek-to') void requestSeek(Math.max(state.seekableStartSeconds || 0,Math.min(state.seekableEndSeconds ?? state.durationSeconds ?? Infinity,value || 0))).catch(error);
      if (command === 'mute') void active.dispatch({type:'set-muted',muted:value === 1}).catch(error);
      if (command === 'rate' && (vod || !state.isLive)) void active.dispatch({type:'set-rate',rate:value || 1}).catch(error);
      if (command === 'volume') void active.dispatch({ type: 'set-volume', volume: Math.min(1, Math.max(0, value ?? 1)) }).catch(error);
    };
    window.addEventListener('pagehide', beforeLeaving);
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('aperture:remote', remote);
    return () => {
      save(false,true); controller.abort(); unsubscribe(); stopCues(); embeddedSubtitles?.dispose(); clearTimeout(holdTimer.current); seekRun.current=null;
      window.clearInterval(interval);
      window.removeEventListener('pagehide', beforeLeaving);
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('aperture:remote', remote);
      if (engine.current === active) engine.current = null;
      setupQueue.current = task.catch(() => {}).then(async () => { await active?.destroy(); }).catch(() => {});
    };
  }, [playback]);
  const shiftTrackId = subtitleDelay !== 0 && !localCaptions && embeddedTrack === null ? snapshot?.selectedSubtitleTrackId ?? null : null;
  useEffect(() => {
    const track = engine.current?.getSnapshot().subtitleTracks.find(candidate => candidate.id === shiftTrackId);
    if (!track || shiftedCues?.trackId === track.id) return;
    const controller = new AbortController();
    const settle = (cues: PlayerSubtitleCue[] | null) => {
      if (controller.signal.aborted) return;
      setShiftedCues({ trackId: track.id, cues });
      if (!cues) setSubtitleDelay(0);
    };
    void loadSubtitleResource(new URL(track.url, location.href).href, track.format === 'srt' ? 'srt' : 'webvtt', controller.signal, { credentials: 'same-origin', fetchFn: tesPlayFetch })
      .then(result => settle(result.live ? null : result.cues), () => settle(null));
    return () => controller.abort();
  }, [shiftTrackId, shiftedCues?.trackId]);
  const useOwnCues = () => { setSubtitleDelay(0); setEmbeddedTrack(null); setLocalCaptions(true); setPanel(null); };
  const dispatch = async (command: PlayerCommand) => {
    if (command.type === 'set-rate' && linkedScreens.steer('rate', command.rate)) return;
    try { await engine.current?.dispatch(command); } catch (reason) { error(reason); } };
  const toggle = async () => {
    const player = engine.current;
    if (!player || failed) return;
    try {
      const state = player.getSnapshot();
      if (state.phase === 'stalled') { await player.dispatch({ type: 'pause' }); return; }
      if (busy || linkedScreens.steer(state.phase === 'playing' ? 'pause' : 'play')) return;
      if (state.phase === 'playing' && (state.audioUnlocked || state.audioTracks.length === 0)) await player.dispatch({ type: 'pause' });
      else {
        if (state.audioTracks.length > 0) await player.unlockAudio();
        if (player.getSnapshot().phase === 'ended') { await seekTo(0); if (rerouting.current) return; }
        if (restartOnResume()) return;
        await player.dispatch({ type: 'play' });
      }
    } catch (reason) { error(reason); }
  };
  const carCommand = (command: 'play' | 'pause') => window.dispatchEvent(new CustomEvent('aperture:remote', { detail: { command } }));
  const carPause = () => { if (nativeOn.current) nativeVideo.current?.pause(); else carCommand('pause'); };
  const carPlay = async () => {
    if (nativeOn.current) { await nativeVideo.current?.play().catch(() => {}); return; }
    const player = engine.current, audio = getAudioContext();
    if (!player) return;
    if (player.getSnapshot().audioTracks.length > 0) {
      if (audio && audio.state !== 'running') await Promise.race([audio.resume().catch(() => {}), wait(1000)]);
      if (engine.current !== player) return;
      if (audio?.state !== 'running') { setMessage('Enable playback on this screen'); return; }
      if (!player.getSnapshot().audioUnlocked) await player.unlockAudio().catch(() => {});
    }
    if (engine.current === player) carCommand('play');
  };
  const readLinked = (): LinkedReading | null => {
    const video = nativeVideo.current, player = engine.current, live = item.type === 'live';
    if (nativeOn.current && video) return { phase: video.ended ? 'ended' : video.seeking || video.readyState < 3 ? 'busy' : video.paused ? 'paused' : 'playing', position: video.currentTime, rate: video.playbackRate, duration: Number.isFinite(video.duration) ? video.duration : null, live, locked: false, smooth: true };
    if (!player || rerouting.current || failed) return null;
    const state = titleSnapshot(player.getSnapshot(), vod);
    const settled = state.phase === 'playing' || state.phase === 'ended' ? state.phase : state.phase === 'paused' || state.phase === 'ready' ? 'paused' : 'busy';
    return { phase: seekRun.current ? 'busy' : settled, position: seekRun.current?.goal ?? state.positionSeconds, rate: state.playbackRate, duration: state.durationSeconds, live: live || state.isLive, locked: state.audioTracks.length > 0 && !state.audioUnlocked && getAudioContext()?.state !== 'running', smooth: false };
  };
  const sendLinked = (command: string, value?: number) => {
    const video = nativeVideo.current;
    if (nativeOn.current && video) {
      if (command === 'play') void video.play().catch(() => {});
      else if (command === 'pause') video.pause();
      else if (command === 'seek-to') video.currentTime = value ?? 0;
      else if (command === 'rate') video.playbackRate = value ?? 1;
      return;
    }
    const player = engine.current, state = player?.getSnapshot();
    const go = () => window.dispatchEvent(new CustomEvent('aperture:remote', { detail: { command, value, linked: true } }));
    if (command === 'play' && player && state?.audioTracks.length && !state.audioUnlocked && getAudioContext()?.state === 'running') void player.unlockAudio().then(go, () => {});
    else go();
  };
  useLinkedPort({ read: readLinked, send: sendLinked }, playback, !autoStart, snapshot?.phase, snapshot?.playbackRate, nativeUrl);
  const start = snapshot?.seekableStartSeconds ?? 0;
  const end = snapshot?.seekableEndSeconds ?? snapshot?.durationSeconds ?? 0;
  const position = snapshot?.positionSeconds ?? 0;
  const isLive = snapshot?.isLive ?? item.type === 'live';
  const seek = (value: number) => { if (isLive || linkedScreens.steer('seek-to', Math.max(start, Math.min(end, value)))) setScrub(null); else void requestSeek(Math.max(start, Math.min(end, value))).catch(error); };
  const seekBy = (amount: number) => { const player = engine.current; if (player) seek((seekRun.current?.goal ?? titleSnapshot(player.getSnapshot(), vod).positionSeconds) + amount); };
  const skip=(side:'left'|'right')=>{
    if(isLive || end<=start || failed)return;
    const amount=side==='left'?-screen.skipSeconds:screen.skipSeconds;seekBy(amount);
    setSeekFeedback(previous=>({side,seconds:previous?.side===side?previous.seconds+screen.skipSeconds:screen.skipSeconds,key:Date.now()}));
    clearTimeout(feedbackTimer.current);feedbackTimer.current=setTimeout(()=>setSeekFeedback(null),850);reveal();
  };
  const releaseHold = () => {
    clearTimeout(holdTimer.current);
    if (heldRate.current === null) return;
    const rate = heldRate.current;
    heldRate.current = null; lastHold.current = performance.now(); setHolding(false);
    void dispatch({ type: 'set-rate', rate });
  };
  const hold = (button: number) => {
    clearTimeout(holdTimer.current);
    if (!screen.holdToSpeedUp || button !== 0 || isLive || failed || busy || snapshot?.phase !== 'playing') return;
    holdTimer.current = setTimeout(() => {
      const state = engine.current?.getSnapshot();
      if (state?.phase !== 'playing' || heldRate.current !== null) return;
      heldRate.current = state.playbackRate || 1; setHolding(true);
      void dispatch({ type: 'set-rate', rate: 2 });
    }, 450);
  };
  const tap=(side:'left'|'right',pointerType:string)=>{
    releaseHold();
    reveal();if(performance.now()-lastHold.current<400||pointerType==='mouse')return;
    const now=performance.now();if(lastTap.current.side===side && now-lastTap.current.time<350){lastTouchSeek.current=now;skip(side);lastTap.current={time:0,side:''};}else lastTap.current={time:now,side};
  };
  useEffect(()=>{
    if(youtube||panel!=='online'&&panel!=='av')return;
    if(panel==='av'&&online.results)return;
    const controller=new AbortController();
    setOnline({});
    const hash = fileHashes.current.url === playback.url ? fileHashes.current.hash : playback.provider && playback.type === 'video' && !vod && (playback.streamKind ?? 'direct-file') === 'direct-file' ? fileHash(playback.url, controller.signal) : Promise.resolve(null);
    void hash.then(value => { if (!controller.signal.aborted) fileHashes.current = { url: playback.url, hash: Promise.resolve(value) }; });
    hash.then(value => searchOnlineSubtitles(item,controller.signal,value)).then(results=>setOnline({results}),error=>{if(!controller.signal.aborted)setOnline({error:errorMessage(error)});});
    return()=>controller.abort();
  },[panel,youtube,item.id,item.type,item.title,item.subtitle,item.year,item.seasonNumber,item.episodeNumber]);
  const pickOnline=async(s:OnlineSubtitle)=>{
    setOnline(o=>({...o,error:undefined,picking:s.fileId}));
    try{
      const cues=parseSubtitles(await downloadOnlineSubtitle(s.fileId),'webvtt');
      setLocalCues(cues);setOnlineCues({cues,label:`${languageName(s.language)} · OpenSubtitles`});useOwnCues();
      void dispatch({type:'select-subtitle-track',trackId:null});
    }catch(error){setOnline(o=>({...o,picking:undefined,error:errorMessage(error)}));}
  };
  const chooseSubtitle=async(trackId:string|null,builtIn:number|null=null)=>{
    const track=builtIn===null?snapshot?.subtitleTracks.find(s=>s.id===trackId):embedded?.header.tracks.find(t=>t.number===builtIn);setLocalCaptions(false);setEmbeddedTrack(builtIn);setSubtitleDelay(0);setPanel(null);
    try{await engine.current?.dispatch({type:'select-subtitle-track',trackId});const language=/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(track?.language||'')?track?.language:null;const value={subtitleLanguage:language||subtitlePreferences.current.subtitleLanguage,subtitlesEnabled:!!trackId||builtIn!==null};subtitlePreferences.current=await api<PlayerPreferences>('/player/preferences',value,'PATCH');}catch(reason){error(reason);}
  };
  const escapes=!!panel||immersive||fullscreen;
  useEffect(()=>{if(!escapes)return;const cancel=(event:Event)=>{if(!(event.target instanceof Node)||!surface.current||!event.target.contains(surface.current))return;event.preventDefault();event.stopImmediatePropagation();if(panel)setPanel(null);else if(document.fullscreenElement)void document.exitFullscreen().catch(()=>{});else setImmersive(false);};window.addEventListener('cancel',cancel,true);return()=>window.removeEventListener('cancel',cancel,true);},[escapes,panel]);
  useEffect(()=>{
    if(remoteOnly||panel)return;
    const frame=requestAnimationFrame(()=>{if(document.activeElement?.contains(surface.current)&&document.activeElement!==surface.current)surface.current?.focus({preventScroll:true});});
    return()=>cancelAnimationFrame(frame);
  },[panel,remoteOnly]);
  const togglePanel=(name:'more'|'av')=>setPanel(open=>open===name||(name==='more'&&(open==='linked'||open==='size'||open==='speed'||open==='audio'))||(name==='av'&&(open==='online'||open==='look'))?null:name);
  const qualities=[...(snapshot?.qualities||[])].filter(q=>q.id!=='auto').sort((a,b)=>(b.height||0)-(a.height||0)||(b.bandwidth||0)-(a.bandwidth||0));
  const audioUnlockRequired = !!snapshot && snapshot.audioTracks.length > 0 && !snapshot.audioUnlocked;
  const showControls=controlsVisible || (!nativeUrl && (snapshot?.phase!=='playing' || audioUnlockRequired || busy)) || !!panel || seekHeld;
  const cueTime = position - subtitleDelay;
  const shifted = subtitleDelay !== 0 && shiftedCues?.trackId === snapshot?.selectedSubtitleTrackId ? shiftedCues?.cues : null;
  const captions = localCaptions ? activeCuesAt(localCues, cueTime) : embedded && embeddedTrack !== null ? activeCuesAt(embedded.cuesFor(embeddedTrack), cueTime) : shifted ? activeCuesAt(shifted, cueTime - (vod?.start ?? 0)) : snapshot?.activeSubtitleCues || [];
  const subtitlesOn = localCaptions || embeddedTrack !== null || !!snapshot?.selectedSubtitleTrackId;
  const fixedTiming = !localCaptions && embeddedTrack === null && !!shiftedCues && !shiftedCues.cues && shiftedCues.trackId === snapshot?.selectedSubtitleTrackId;
  const playingNow = snapshot?.phase === 'playing', seekingNow = snapshot?.phase === 'seeking' && !audioUnlockRequired;
  const total = snapshot?.durationSeconds || end, shown = scrub ?? position;
  const remaining = Math.max(0, total - shown);
  const sponsorSkips = useSponsorSegments(playback, isLive, screen.sponsorSegments);
  const skips = useMemo(() => [...(playback.skips || []), ...sponsorSkips], [playback.skips, sponsorSkips]);
  const skippable = !!snapshot && !['idle', 'loading', 'ended', 'stopped', 'error'].includes(snapshot.phase) && !isLive && !remoteOnly && !nativeUrl && !failed && !audioUnlockRequired;
  const skipNow = skippable ? activeSkip(skips, shown, screen, { duration: total, hasNext: !!next && !!onNavigate, skipped: skipped.current }) : null;
  const skipButton = skipNow && !skipNow.auto && !panel ? skipNow : null;
  useEffect(() => {
    if (!skipNow?.auto || !playingNow || scrub !== null) return;
    skipped.current.add(skipNow.key);
    seek(skipNow.to);
    setSkipNote(true);
    clearTimeout(skipNoteTimer.current); skipNoteTimer.current = setTimeout(() => setSkipNote(false), 2000);
  }, [skipNow?.auto, skipNow?.key, playingNow, scrub]);
  useEffect(() => {
    if (skipButton || !skipFocused.current) return;
    skipFocused.current = false;
    if (!panel) surface.current?.focus({ preventScroll: true });
  }, [skipButton?.key, panel]);
  const nextPill = !skipNow && !beforeCredits(skips, shown, screen) && !!next && !!onNavigate && !isLive && total > 0 && snapshot?.phase !== 'ended' && remaining <= Math.min(60, total / 10);
  const nextName = item.type === 'episode' ? 'Next episode' : 'Next video';
  const line = itemLine(item), carLine = mediaLine(item);
  const rateNow = snapshot?.playbackRate || 1;
  const carSkip = (direction: 1 | -1, seconds: number = screen.skipSeconds) => {
    const video = nativeVideo.current;
    if (nativeOn.current) { if (video && Number.isFinite(video.duration)) video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + direction * seconds)); }
    else if (!isLive && end > start && !failed) { seekBy(direction * seconds); reveal(); }
  };
  const carGo = (direction: 1 | -1) => { const title = direction > 0 ? next : previous; if (title && onNavigate) onNavigate(title); else carSkip(direction); };
  const carMoves = useRef({ carSkip, carGo });
  carMoves.current = { carSkip, carGo };
  const canGoNext = !isLive || !!(next && onNavigate), canGoBack = !isLive || !!(previous && onNavigate);
  useEffect(() => {
    if (!screen.carAudioControls) { mediaSource.close(); return; }
    mediaSource.show(mediaInfo(artTitle(item), carLine, [item.poster, item.backdrop], location.href), {
      play: () => void carPlay(), pause: carPause,
      next: canGoNext ? () => carMoves.current.carGo(1) : undefined, previous: canGoBack ? () => carMoves.current.carGo(-1) : undefined,
      forward: isLive ? undefined : seconds => carMoves.current.carSkip(1, seconds), back: isLive ? undefined : seconds => carMoves.current.carSkip(-1, seconds),
    });
    if (intent.current) setIntent(true);
  }, [screen.carAudioControls, playback, item.title, carLine, item.poster, item.backdrop, canGoNext, canGoBack, isLive]);
  useEffect(() => {
    if (!nativeUrl) mediaSource.setPosition(isLive ? null : { duration: total, position: shown, rate: rateNow });
  }, [screen.carAudioControls, nativeUrl, isLive, total, snapshot?.phase, rateNow, Math.floor(shown / 5)]);
  const nativePosition = (video: HTMLVideoElement) => mediaSource.setPosition(isLive ? null : { duration: video.duration, position: video.currentTime, rate: video.playbackRate });
  const selectedQuality = snapshot?.qualities.find(q => q.id === snapshot.selectedQualityId);
  const diagnostics = engine.current?.getSnapshot().diagnostics ?? snapshot?.diagnostics;
  const automatic = snapshot?.qualities.find(q => q.id === 'auto');
  const sizeName = (width?: number | null, height?: number | null) => !width && !height ? '' : (width || 0) >= 3800 ? '4K' : (width || 0) >= 2500 ? '1440p' : (width || 0) >= 1880 ? '1080p' : (width || 0) >= 1240 ? '720p' : (width || 0) >= 840 ? '480p' : `${height}p`;
  const playingSize = sizeName(diagnostics?.codedWidth, diagnostics?.codedHeight) || sizeName(automatic?.width, automatic?.height);
  const autoLabel = `Auto${playingSize ? ` · ${playingSize}` : ''}`;
  const trackName = (track?: { label?: string | null; language?: string | null }) => { const name = track?.label || track?.language || ''; return /^[a-z]{2,3}(-[a-z]{2})?$/i.test(name) ? languageLabel(languageKey(name)) : name; };
  const audioLabel = trackName(snapshot?.audioTracks.find(track => track.id === snapshot.selectedAudioTrackId)) || 'Default';
  const embeddedName = (track: { name: string | null; language: string | null; forced: boolean; hearingImpaired: boolean }) => track.name || languageLabel(languageKey(track.language || ''));
  const chosenBuiltIn = embedded?.header.tracks.find(track => track.number === embeddedTrack);
  const subtitleLabel = localCaptions ? 'Your subtitles' : chosenBuiltIn ? embeddedName(chosenBuiltIn) : snapshot?.subtitleTracks.find(track => track.id === snapshot.selectedSubtitleTrackId)?.label || 'Off';
  const sizeLabel = selectedQuality && selectedQuality.id !== 'auto' ? sizeName(selectedQuality.width, selectedQuality.height) || selectedQuality.label : autoLabel;
  const rate = snapshot?.playbackRate || 1, speedLocked = !snapshot || snapshot.isLive || busy;
  const sampleRate = screen.showStats ? getAudioContext()?.sampleRate : undefined;
  const stats: [string, string][] = !screen.showStats ? [] : [
    ['Route', `${playback.route === 'server' ? `Server · ${playback.processing?.mode === 'convert' ? 'converting' : 'copying'}` : 'This screen'}${diagnostics?.route ? ` · ${diagnostics.route}` : ''}`],
    ['Video', [diagnostics?.videoCodec, diagnostics?.codedWidth ? `${diagnostics.codedWidth}×${diagnostics.codedHeight}` : ''].filter(Boolean).join(' · ') || '–'],
    ['Frames', `${diagnostics?.renderedFrames ?? 0} drawn · ${diagnostics?.droppedFrames ?? 0} dropped`],
    ['Decoder queues', diagnostics ? `video ${diagnostics.videoQueueDepth} · audio ${diagnostics.audioQueueSeconds.toFixed(1)} s · ready ${diagnostics.bufferedAheadSeconds.toFixed(0)} s` : '–'],
    ['Sound', [diagnostics?.audioCodec, sampleRate ? `${(sampleRate / 1000).toFixed(1)} kHz` : '', diagnostics?.audioContextState].filter(Boolean).join(' · ')],
    ['Screen', screenProfile || 'Not reported yet'],
    ['Picture size', qualities.length ? sizeLabel : 'one size'],
    ['Fallback', nativeUrl ? 'Browser’s own player' : 'None'],
    ['Car controls', screen.carAudioControls ? mediaSource.report() : 'Off'],
  ];
  const head = (title: string, back?: () => void) => <div className="zs-hd">
    <button type="button" className="zs-x" aria-label={back ? 'Back' : `Close ${title.toLowerCase()}`} onClick={back ?? (() => setPanel(null))}><i>{back ? <ChevronLeft aria-hidden="true" /> : <X aria-hidden="true" />}</i></button>
    <h2>{title}</h2><span aria-hidden="true" />
  </div>;
  const choice = (key: string, label: string, on: boolean, pick: () => void, disabled = false) => <button key={key} type="button" className="ps-row" role="menuitemradio" aria-checked={on} disabled={disabled} onClick={pick}><span className="ps-lbl">{label}</span>{on && <Check className="ps-ck" aria-hidden="true" />}</button>;
  const ico = (icon?: ReactNode) => icon && <span className="ps-ico" aria-hidden="true">{icon}</span>;
  const go = (key: string, label: string, value: string, open: () => void, disabled = false, icon?: ReactNode) => <button key={key} type="button" className="ps-row" disabled={disabled} onClick={open}>{ico(icon)}<span className="ps-lbl">{label}</span>{value && <span className="ps-val">{value}</span>}<ChevronRight className="ps-chev" aria-hidden="true" /></button>;
  const toggleRow = (label: string, checked: boolean, change: (value: boolean) => void, icon?: ReactNode) => <div className="ps-row">{ico(icon)}<span className="ps-lbl">{label}</span><Switch label={label} checked={checked} onChange={change} /></div>;
  return <div ref={surface} className={`tesplayer sutro-player ${immersive?'immersive':''} ${!remoteOnly&&showControls?'controls-visible':''} ${skipButton?'has-skip':''}`} aria-label="TesPlayer" data-fallback={fallback ?? undefined} onPointerMove={remoteOnly?undefined:reveal} onMouseDown={remoteOnly?undefined:event=>{if(event.target instanceof Element&&event.target.closest('button'))event.preventDefault();}} onKeyDownCapture={remoteOnly?undefined:reveal} onKeyDown={(event) => {
    if(remoteOnly)return;
    if (!(event.target instanceof HTMLElement) || event.target.closest('input, select, button')) return;
    if(event.key.toLowerCase()==='f'){event.preventDefault();toggleFullscreen();}
    if (event.code === 'Space' || event.key.toLowerCase() === 'k') { event.preventDefault(); void toggle(); }
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && end > start) { event.preventDefault(); seekBy(event.key === 'ArrowLeft' ? -screen.skipSeconds : screen.skipSeconds); }
    if (event.key.toLowerCase() === 'm') void dispatch({ type: 'set-muted', muted: !snapshot?.muted });
  }} tabIndex={remoteOnly?-1:0}>
    <div className="tesplayer-picture">
      {nativeUrl ? <video ref={nativeVideo} src={nativeUrl} controls autoPlay playsInline aria-label={`${item.title} video`}
        onLoadedMetadata={e=>{if(lastPosition.current>0&&Number.isFinite(e.currentTarget.duration))e.currentTarget.currentTime=lastPosition.current;nativePosition(e.currentTarget);}}
        onPlaying={e=>{playing.current();reportError.current('');setIntent(true);nativePosition(e.currentTarget);}}
        onSeeked={e=>nativePosition(e.currentTarget)}
        onTimeUpdate={e=>{lastPosition.current=e.currentTarget.currentTime;if(Number.isFinite(e.currentTarget.duration))lastDuration.current=e.currentTarget.duration;}}
        onPause={e=>{if(!nativeOn.current)return;setIntent(false);progress.current(e.currentTarget.currentTime,lastDuration.current,'paused');}}
        onEnded={()=>{setIntent(false);progress.current(lastDuration.current,lastDuration.current,'stopped');ended.current();}}
        onError={nativeFailed} /> : <canvas ref={canvas} aria-label={`${item.title} video`} />}
      {!nativeUrl && (!snapshot || snapshot.diagnostics.renderedFrames === 0) && item.poster && <img className="tesplayer-poster" src={item.backdrop || item.poster} alt="" />}
      {item.type === 'audio' && <div className="tesplayer-audio"><Radio size={48} /><span>{item.title}</span></div>}
      {!remoteOnly&&!nativeUrl&&<div className="tesplayer-touch-zones"><div aria-hidden="true" onPointerDown={e=>hold(e.button)} onPointerCancel={releaseHold} onPointerLeave={releaseHold} onPointerUp={e=>tap('left',e.pointerType)} onDoubleClick={()=>{if(performance.now()-lastTouchSeek.current>500)skip('left');}}/><div aria-hidden="true" onPointerDown={e=>hold(e.button)} onPointerCancel={releaseHold} onPointerLeave={releaseHold} onPointerUp={e=>tap('right',e.pointerType)} onDoubleClick={()=>{if(performance.now()-lastTouchSeek.current>500)skip('right');}}/></div>}
      {seekFeedback&&<div key={seekFeedback.key} className={`seek-feedback ${seekFeedback.side}`} role="status">{seekFeedback.side==='right'?<><ChevronRight/><ChevronRight/><ChevronRight/></>:<><ChevronLeft/><ChevronLeft/><ChevronLeft/></>}<span>{seekFeedback.seconds} seconds</span></div>}
      <LinkedNote />
      {holding && <div className="pl-hold glass" role="status"><FastForward aria-hidden="true" />2×</div>}
      {skipNote && !holding && <div className="pl-hold glass" role="status"><FastForward aria-hidden="true" />Skipped sponsor</div>}
      {nativeUrl ? null : remoteOnly ? ((busy || audioUnlockRequired || failed || snapshot?.phase==='paused')&&<div className="tesplayer-overlay">
        {busy?<LoaderCircle className="spin" size={32}/>:audioUnlockRequired?<button className="button primary" onClick={()=>void toggle()}>Enable sound</button>:null}
        <span role="status">{busy?message:audioUnlockRequired?'Tap once to enable picture and sound. Then use your phone.':failed?'Choose another title on your phone.':'Paused · Use your phone to resume.'}</span>
      </div>) : null}
      {captions.length > 0 && <div className="tesplayer-captions" aria-live="off" style={subtitleStyle(screen)}>{captions.map((cue, index) => <span key={`${cue.id}-${index}`}>{cue.text}</span>)}</div>}
      {!remoteOnly && stats.length > 0 && <section className="zs st-sheet glass-strong pl-dark tp" aria-label="Playback stats">
        <div className="zs-hd"><button type="button" className="zs-x" aria-label="Close playback stats" onClick={() => setScreen({ showStats: false })}><i><X aria-hidden="true" /></i></button><h2>Playback stats</h2><span aria-hidden="true" /></div>
        <div className="zs-group"><dl className="st-list">{stats.map(([label, value]) => <div className="st-row" key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></div>
      </section>}
      {skipButton && <div className="pl-skip-now pl-dark tp"><button type="button" className="pl-b wide glass" aria-label={skipButton.action === 'next' ? `Next: ${next!.title}` : undefined} onFocus={() => { skipFocused.current = true; }} onBlur={() => { skipFocused.current = false; }}
        onClick={() => { if (skipButton.action === 'next') onNavigate!(next!); else seek(skipButton.to); }}>{skipButton.action === 'next' ? <><SkipForward aria-hidden="true" />{nextName}</> : <><FastForward aria-hidden="true" />{SKIP_LABELS[skipButton.kind]}</>}</button></div>}
      {!remoteOnly && <div className="pl-ui pl-dark tp" onFocusCapture={reveal}>
        <div className="tp-scrim-top" aria-hidden="true" /><div className="tp-scrim-bottom" aria-hidden="true" />
        <div className="pl-top">
          {onClose && <button type="button" className="pl-b glass pl-close" aria-label="Close player" title="Close player" onClick={onClose}><X aria-hidden="true" /></button>}
          <button type="button" className="pl-b glass" aria-label={fullscreen || immersive ? 'Exit full screen' : 'Full screen'} title={fullscreen || immersive ? 'Exit full screen' : 'Full screen'} aria-pressed={fullscreen || immersive} onClick={toggleFullscreen}>{fullscreen || immersive ? <Minimize aria-hidden="true" /> : <Maximize aria-hidden="true" />}</button>
        </div>
        {!nativeUrl && <>
          <div className="pl-tr"><div className="pl-volume glass">
            <button type="button" className="pl-b" aria-label={snapshot?.muted ? 'Unmute' : 'Mute'} title={snapshot?.muted ? 'Unmute' : 'Mute'} disabled={!snapshot} onClick={() => void dispatch({ type: 'set-muted', muted: !snapshot?.muted })}>{snapshot?.muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}</button>
            <input className="pl-vol" aria-label="Volume" type="range" min="0" max="1" step="0.05" value={snapshot?.volume ?? 1} disabled={!snapshot} onChange={(e) => void dispatch({ type: 'set-volume', volume: Number(e.target.value) })} />
          </div></div>
          <div className="pl-center">
            {busy && !seekingNow ? <LoaderCircle className="spin pl-spin" aria-hidden="true" /> : failed ? <Button variant="primary" onClick={() => { reportError.current(''); freshRetry.current(false); }}>Try again</Button> : audioUnlockRequired ? <Button variant="primary" onClick={() => { reveal(); void toggle(); }}>Enable sound on this screen</Button> : <div className="pl-center-row">
              {previous && onNavigate && <button type="button" className="pl-b glass pl-skip pl-nav" aria-label={`Previous: ${previous.title}`} title="Previous" onClick={() => onNavigate(previous)}><SkipBack aria-hidden="true" fill="currentColor" /></button>}
              {!isLive && <button type="button" className="pl-b glass pl-skip" aria-label={`Back ${screen.skipSeconds} seconds`} title={`Back ${screen.skipSeconds} seconds`} disabled={end <= start} onClick={() => { reveal(); seekBy(-screen.skipSeconds); }}><SkipIcon seconds={screen.skipSeconds} back /></button>}
              <button type="button" className="pl-b glass pl-big" aria-busy={seekingNow} aria-label={playingNow || (seekingNow && intent.current) ? 'Pause' : snapshot?.phase === 'ended' ? 'Play again' : 'Play'} disabled={!snapshot} onClick={() => { reveal(); void toggle(); }}>{seekingNow ? <LoaderCircle className="spin" aria-hidden="true" /> : playingNow ? <PauseIcon /> : <PlayIcon />}</button>
              {!isLive && <button type="button" className="pl-b glass pl-skip" aria-label={`Forward ${screen.skipSeconds} seconds`} title={`Forward ${screen.skipSeconds} seconds`} disabled={end <= start} onClick={() => { reveal(); seekBy(screen.skipSeconds); }}><SkipIcon seconds={screen.skipSeconds} /></button>}
              {next && onNavigate && <button type="button" className="pl-b glass pl-skip pl-nav" aria-label={`Next: ${next.title}`} title="Next" onClick={() => onNavigate(next)}><SkipForward aria-hidden="true" fill="currentColor" /></button>}
            </div>}
            {((busy && !seekingNow) || audioUnlockRequired) && <p className="pl-status" role="status">{audioUnlockRequired ? 'Your phone is ready. Tap once here to start picture and sound.' : message}</p>}
          </div>
          <div className="pl-bottom">
            <div className="pl-row">
              <div className="pl-title"><b>{artTitle(item)}</b>{line && <span>{line}</span>}</div>
              <div className="pl-ctrls">
                {nextPill && <button type="button" className="pl-b wide glass" aria-label={`Next: ${next!.title}`} onClick={() => onNavigate!(next!)}><SkipForward aria-hidden="true" />{nextName}</button>}
                <button type="button" className={`pl-b glass ${panel === 'av' || panel === 'online' ? 'is-on' : ''}`} aria-label="Audio and subtitles" title="Audio and subtitles" aria-expanded={panel === 'av' || panel === 'online'} disabled={!snapshot} onClick={() => togglePanel('av')}><MessageSquareText aria-hidden="true" /></button>
                <button type="button" className={`pl-b glass ${panel && panel !== 'av' && panel !== 'online' ? 'is-on' : ''}`} aria-label="Settings: quality, speed, audio, subtitles" title="Settings" aria-expanded={!!panel && panel !== 'av' && panel !== 'online'} onClick={() => togglePanel('more')}><Ellipsis aria-hidden="true" /></button>
              </div>
            </div>
            {isLive ? <div className="pl-live"><LiveIndicator playing={playingNow} /></div> : <Seeker start={start} end={end} position={shown} buffered={position + (diagnostics?.bufferedAheadSeconds ?? 0)} total={total} rate={rateNow} disabled={!snapshot || end <= start || busy} onSeek={seek} onSkip={seekBy} onHold={held => { setSeekHeld(held); if (!held) reveal(); }} />}
          </div>
          {panel === 'more' && <section className="zs ps-sheet glass-strong" aria-label="Settings">
            {head('Settings')}
            <div className="zs-scroll">
              <button type="button" className="ps-card" aria-label={`Source and quality: ${item.source || ''} ${playingSize}`} onClick={() => setPanel(item.alternates?.length && onNavigate ? 'source' : 'size')}>
                {(item.backdrop || item.poster) && <img src={item.backdrop || item.poster} alt="" />}
                <span className="ps-card-text"><b>{artTitle(item)}</b><span className="ps-chips">{playingSize && <i className="on">{playingSize}</i>}{item.source && <i>{item.source}{item.alternates?.length ? ` · 1 of ${item.alternates.length + 1}` : ''}</i>}{item.type === 'episode' && <i>{episodeLabel(item)}</i>}</span></span>
              <ChevronRight className="ps-card-chev" aria-hidden="true" /></button>
              {!isLive && <div className="zs-group"><div className="ps-row ps-speed">{ico(<Gauge />)}<span className="ps-lbl">Speed</span>
                <span className="ps-seg" role="radiogroup" aria-label="Speed">{[0.5, 0.75, 1, 1.25, 1.5, 2].map(value => <button key={value} type="button" role="radio" aria-checked={rate === value} disabled={speedLocked} onClick={() => void dispatch({ type: 'set-rate', rate: value })}>{value}×</button>)}</span>
              </div></div>}
              <div className="zs-group">
                {go('size', 'Quality', qualities.length ? sizeLabel : playingSize || 'Source', () => setPanel('size'), !snapshot, <Signal />)}
                {go('audio', 'Audio', audioLabel, () => setPanel('audio'), !snapshot, <Languages />)}
                {go('subs', 'Subtitles', subtitleLabel, () => setPanel('av'), !snapshot, <Captions />)}
              </div>
              <div className="zs-group">
                {toggleRow('Play next episode', screen.playNextEpisode, value => setScreen({ playNextEpisode: value }), <ListEnd />)}
                {toggleRow('Show in car audio controls', screen.carAudioControls, value => setScreen({ carAudioControls: value }), <Car />)}
                {toggleRow('Playback stats', screen.showStats, value => setScreen({ showStats: value }), <Activity />)}
                {canTranscode && toggleRow(`${mediaServerNames[item.providerType || ''] || 'Server'} compatibility`, plexCompatibility, onCompatibilityChange, <Server />)}
              </div>
              <div className="zs-group">
                <LinkedScreensRow onOpen={() => setPanel('linked')} />
                {previous && onNavigate && go('previous', 'Previous', previous.title, () => onNavigate(previous), false, <SkipBack />)}
                {next && onNavigate && go('next', 'Next', next.title, () => onNavigate(next), false, <SkipForward />)}
                {onEpisodes && go('episodes', 'Episodes', '', () => { setPanel(null); onEpisodes(); }, false, <ListVideo />)}
                <button type="button" className="ps-row" disabled={!snapshot} onClick={() => void dispatch({ type: 'set-aspect-mode', mode: snapshot?.aspectMode === 'fill' ? 'fit' : 'fill' })}>{ico(<Scaling />)}<span className="ps-lbl">Picture size</span><span className="ps-val">{snapshot?.aspectMode === 'fill' ? 'Fill screen' : 'Fit'}</span></button>
                <button type="button" className="ps-row" disabled={!snapshot} onClick={() => void dispatch({ type: 'set-rotation', degrees: (((snapshot?.rotationDegrees || 0) + 90) % 360) as 0 | 90 | 180 | 270 })}>{ico(<RotateCw />)}<span className="ps-lbl">Rotate picture</span><span className="ps-val">{snapshot?.rotationDegrees || 0}°</span></button>
              </div>
            </div>
          </section>}
          {(panel === 'size' || panel === 'audio' || panel === 'av' || panel === 'speed' || panel === 'source') && (() => {
            const query = youtube ? '' : subtitleQuery.trim().toLowerCase();
            const tracks = (snapshot?.subtitleTracks || []).filter(track => !query || `${track.label} ${track.language || ''} ${languageLabel(track.language)}`.toLowerCase().includes(query));
            const copies = item.alternates || [];
            const tabs = [...(copies.length && onNavigate ? [['source', 'Source', false]] as const : []), ['size', 'Quality', !snapshot], ['audio', 'Audio', !snapshot?.audioTracks.length], ['av', 'Subtitles', !snapshot], ['speed', 'Speed', speedLocked]] as const;
            const groups = [...tracks.reduce((map, track) => { const key = languageKey(track.language || track.label); map.set(key, [...(map.get(key) || []), track]); return map; }, new Map<string, typeof tracks>())]
              .sort(([a], [b]) => languageLabel(a).localeCompare(languageLabel(b)));
            const title = tabs.find(([id]) => id === panel)![1];
            return <section className="zs ps-sheet glass-strong" aria-label={title}>
              {head(title, () => setPanel('more'))}
              <div className="ps-tabs" role="tablist" aria-label="Player settings">{tabs.map(([id, label, disabled]) => <button key={id} type="button" role="tab" aria-selected={panel === id} disabled={disabled && panel !== id} onClick={() => setPanel(id)}>{label}</button>)}</div>
              <div className="zs-scroll">
                {panel === 'source' && <>
                  <p className="zs-label">{copies.length + 1} sources</p>
                  <div className="zs-group" role="menu">
                    {[item, ...copies].map((copy, index) => <button key={`${copy.connectionId}:${copy.id}`} type="button" className="ps-row ps-source" role="menuitemradio" aria-checked={index === 0} disabled={index === 0}
                      onClick={() => { setPanel(null); onNavigate?.({ ...copy, alternates: [item, ...copies].filter(other => other !== copy).map(other => ({ ...other, alternates: undefined })), resumeSeconds: Math.max(0, position) }); }}>
                      <span className="ps-flag ps-badge" aria-hidden="true">{(copy.source || '?').slice(0, 1).toUpperCase()}</span>
                      <span className="ps-lbl">{copy.source}<small>{index === 0 ? 'In use' : 'Switch and keep your place'}</small></span>
                      {index === 0 && <Check className="ps-ck" aria-hidden="true" />}
                    </button>)}
                  </div>
                </>}
                {panel === 'size' && !qualities.length && <>
                  <div className="zs-group" role="menu">{choice('only', playingSize ? `${playingSize} · as sent by ${item.source || 'the source'}` : 'As sent by the source', true, () => {})}</div>
                  <p className="zs-foot">{item.alternates?.length && onNavigate ? 'This source sends one quality. Pick another source to change it.' : 'This source sends one quality.'}</p>
                  {item.alternates?.length && onNavigate ? <div className="zs-group">{go('to-source', 'Choose another source', `${item.alternates.length + 1} sources`, () => setPanel('source'))}</div> : null}
                </>}
                {panel === 'size' && qualities.length > 0 && <>
                  <div className="zs-group" role="menu">
                    {choice('auto', autoLabel, !selectedQuality || selectedQuality.id === 'auto', () => void dispatch({ type: 'select-quality', qualityId: 'auto' }), busy)}
                    {qualities.map(q => choice(q.id, sizeName(q.width, q.height) || q.label || q.id, snapshot?.selectedQualityId === q.id, () => void dispatch({ type: 'select-quality', qualityId: q.id }), busy))}
                  </div>
                  <p className="zs-foot">Changing the quality keeps your place.</p>
                </>}
                {panel === 'audio' && <div className="zs-group" role="menu">{snapshot?.audioTracks.length ? snapshot.audioTracks.map(track => choice(track.id, [languageFlag(track.language || track.label), trackName(track) || 'Audio'].filter(Boolean).join(' '), snapshot.selectedAudioTrackId === track.id, () => { setPanel(null); void dispatch({ type: 'select-audio-track', trackId: track.id }); }, busy)) : <p className="ps-note">This source has one audio track.</p>}</div>}
                {panel === 'av' && (() => {
                  const onlineList = (!youtube && online.results || []).filter(result => !query || `${languageLabel(result.language)} ${result.release}`.toLowerCase().includes(query));
                  const builtIn = (embedded?.header.tracks || []).filter(track => !query || `${track.name || ''} ${track.language || ''} ${languageLabel(languageKey(track.language || ''))}`.toLowerCase().includes(query));
                  const keys = [...new Set([...groups.map(([key]) => key), ...builtIn.map(track => languageKey(track.language || '')), ...onlineList.map(result => languageKey(result.language))])]
                    .sort((a, b) => languageLabel(a).localeCompare(languageLabel(b)));
                  return <>
                    {!youtube && <><label className="ps-search"><Search aria-hidden="true" /><input type="search" value={subtitleQuery} onChange={event => setSubtitleQuery(event.target.value)} placeholder="Search language…" aria-label="Search subtitle languages" /></label>
                    <div className="zs-group">
                      <label className="ps-row ps-upload">{ico(<Upload />)}<span className="ps-lbl">Upload subtitle file<small>.srt or .vtt</small></span>
                        <input type="file" accept=".srt,.vtt,text/vtt,application/x-subrip" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (!file) return; void file.arrayBuffer().then(data => { const text = subtitleText(data, subtitleFileLanguage(file.name)); const cues = parseSubtitles(text, /^\uFEFF?WEBVTT/.test(text.trimStart()) || /\.vtt$/i.test(file.name) ? 'webvtt' : 'srt'); setLocalCues(cues); setOnlineCues({ cues, label: file.name }); useOwnCues(); void dispatch({ type: 'select-subtitle-track', trackId: null }); }); }} /></label>
                      <button type="button" className="ps-row" onClick={() => { setPasteCaptions(true); setPanel(null); }}>{ico(<ClipboardPaste />)}<span className="ps-lbl">Paste subtitle text</span></button>
                      <button type="button" className="ps-row" onClick={() => setPanel('online')}>{ico(<Search />)}<span className="ps-lbl">Search OpenSubtitles<small>{online.error ? 'Unavailable' : !online.results ? 'Searching…' : online.results.length ? `${online.results.length} found online` : 'Nothing found in your languages'}</small></span></button>
                    </div></>}
                    {youtube && !keys.length ? <p className="ps-note">This video has no subtitles.</p> : <div className="zs-group" role="menu">
                      {choice('off', 'Off', !subtitlesOn, () => void chooseSubtitle(null))}
                      {!!localCues.length && choice('local', onlineCues?.cues === localCues ? onlineCues.label : 'Your subtitles', localCaptions, useOwnCues)}
                    </div>}
                    <div className="zs-group">
                      {subtitlesOn && <div className="ps-row ps-delay"><span className="ps-lbl">Timing<small aria-live="polite">{fixedTiming ? 'This track cannot be moved' : subtitleDelayLabel(subtitleDelay)}</small></span>
                        <Button small aria-label="Show subtitles earlier" disabled={fixedTiming} onClick={() => setSubtitleDelay(value => clampSubtitleDelay(value - SUBTITLE_DELAY_STEP))}><Minus aria-hidden="true" /></Button>
                        <Button small aria-label="Show subtitles later" disabled={fixedTiming} onClick={() => setSubtitleDelay(value => clampSubtitleDelay(value + SUBTITLE_DELAY_STEP))}><Plus aria-hidden="true" /></Button>
                      </div>}
                      {go('look', 'Size and style', subtitleSizeNames[screen.subtitleSize], () => setPanel('look'))}
                    </div>
                    {keys.length > 0 && <div className="zs-group" role="menu" aria-label="Languages">
                      {keys.map(key => {
                        const inVideo = groups.find(([group]) => group === key)?.[1] || [];
                        const fromWeb = onlineList.filter(result => languageKey(result.language) === key);
                        const inFile = builtIn.filter(track => languageKey(track.language || '') === key);
                        const count = inVideo.length + inFile.length + fromWeb.length;
                        const chosen = !localCaptions && inFile.some(track => track.number === embeddedTrack) || !localCaptions && embeddedTrack === null && inVideo.some(track => snapshot?.selectedSubtitleTrackId === track.id);
                        const open = openLanguage === key;
                        return <Fragment key={key}>
                          <button type="button" className="ps-row ps-lang" aria-expanded={open} aria-checked={chosen} onClick={() => setOpenLanguage(current => current === key ? null : key)}>
                            <span className="ps-flag" aria-hidden="true">{languageFlag(key) || languageLabel(key).slice(0, 2).toUpperCase()}</span>
                            <span className="ps-lbl">{languageLabel(key)}</span>
                            {chosen && <Check className="ps-ck" aria-hidden="true" />}
                            <span className="ps-count">{count}</span>
                          </button>
                          {open && inFile.map(track => <button key={track.id} type="button" className="ps-row ps-sub" role="menuitemradio" aria-checked={!localCaptions && embeddedTrack === track.number} onClick={() => void chooseSubtitle(null, track.number)}>
                            <span className="ps-lbl">{embeddedName(track)}<small>{['Built into this file', track.forced ? 'Forced' : '', track.hearingImpaired ? 'SDH' : ''].filter(Boolean).join(' · ')}</small></span>{!localCaptions && embeddedTrack === track.number && <Check className="ps-ck" aria-hidden="true" />}
                          </button>)}
                          {open && inVideo.map(track => <button key={track.id} type="button" className="ps-row ps-sub" role="menuitemradio" aria-checked={!localCaptions && snapshot?.selectedSubtitleTrackId === track.id} onClick={() => void chooseSubtitle(track.id)}>
                            <span className="ps-lbl">{track.label || languageLabel(key)}<small>{youtube && refusedCaptions.includes(mediaAddress(track.url)) ? 'YouTube did not send these' : track.id.startsWith('youtube-auto-') ? 'Made automatically by YouTube' : track.id.startsWith('youtube-translated-') ? 'Translated automatically by YouTube' : 'In this video'}</small></span>{!localCaptions && snapshot?.selectedSubtitleTrackId === track.id && <Check className="ps-ck" aria-hidden="true" />}
                          </button>)}
                          {open && fromWeb.map(result => <button key={result.fileId} type="button" className="ps-row ps-sub" role="menuitem" title={result.release} disabled={online.picking !== undefined} onClick={() => void pickOnline(result)}>
                            <span className="ps-lbl">{result.release || languageLabel(key)}<small>{online.picking === result.fileId ? 'Loading…' : [result.fileMatch ? 'Matches your file' : '', result.hearingImpaired ? 'SDH' : '', `${result.downloads.toLocaleString()} downloads`, 'OpenSubtitles'].filter(Boolean).join(' · ')}</small></span>
                          </button>)}
                        </Fragment>;
                      })}
                    </div>}
                                        {query && !keys.length && <p className="ps-note">No subtitles match “{subtitleQuery}”.</p>}
                  </>;
                })()}
                {panel === 'speed' && <div className="zs-group" role="menu">
                  {[0.5, 0.75, 1, 1.25, 1.5, 2].map(value => choice(String(value), value === 1 ? 'Normal (1×)' : `${value}×`, rate === value, () => void dispatch({ type: 'set-rate', rate: value }), speedLocked))}
                </div>}
              </div>
            </section>;
          })()}
          {panel === 'linked' && <LinkedScreensPanel head={head('Linked screens', () => setPanel('more'))} item={item} />}
          {panel === 'look' && <section className="zs ps-sheet glass-strong" aria-label="Subtitle size and style">
            {head('Size and style', () => setPanel('av'))}
            <div className="zs-scroll">
              <p className="zs-label">Size</p>
              <div className="zs-group" role="menu" aria-label="Subtitle size">{SUBTITLE_SIZES.map(value => choice(String(value), subtitleSizeNames[value], screen.subtitleSize === value, () => setScreen({ subtitleSize: value })))}</div>
              <p className="zs-label">Colour</p>
              <div className="zs-group" role="menu" aria-label="Subtitle colour">{SUBTITLE_COLORS.map(value => choice(value, subtitleColorNames[value], screen.subtitleColor === value, () => setScreen({ subtitleColor: value })))}</div>
              <p className="zs-label">Background</p>
              <div className="zs-group" role="menu" aria-label="Subtitle background">{SUBTITLE_BACKGROUNDS.map(value => choice(value, subtitleBackgroundNames[value], screen.subtitleBackground === value, () => setScreen({ subtitleBackground: value })))}</div>
              <p className="zs-foot">Applies to this screen.</p>
            </div>
          </section>}
          {panel === 'online' && !youtube && <section className="zs ps-sheet glass-strong" aria-label="Subtitles online">
            {head('Subtitles online', () => setPanel('av'))}
            <div className="zs-scroll">
              {online.error && <p className="ps-note" role="alert">{online.error}</p>}
              {!online.results && !online.error && <p className="ps-note" role="status">Searching OpenSubtitles…</p>}
              {online.results && !online.results.length && <p className="ps-note">OpenSubtitles has no subtitles for this title in your languages.</p>}
              {!!online.results?.length && <div className="zs-group" role="menu">{online.results.map(s => <button key={s.fileId} type="button" className="ps-row" role="menuitem" title={s.release} disabled={online.picking !== undefined} onClick={() => void pickOnline(s)}>
                <span className="ps-lbl">{languageName(s.language)}{s.hearingImpaired ? ' (SDH)' : ''}</span>
                <span className="ps-val">{online.picking === s.fileId ? 'Loading…' : [s.fileMatch ? 'Matches your file' : '', s.release, `${s.downloads.toLocaleString()} downloads`].filter(Boolean).join(' · ')}</span>
              </button>)}</div>}
              <p className="ps-note">From OpenSubtitles.com</p>
            </div>
          </section>}
        </>}
      </div>}
      {children}
    </div>
    {pasteCaptions&&<Sheet title="Add subtitles" onClose={()=>setPasteCaptions(false)} trailing={<Button variant="primary" small onClick={()=>{const cues=parseSubtitles(captionText,captionText.trimStart().startsWith('WEBVTT')?'webvtt':'srt');setLocalCues(cues);useOwnCues();setPasteCaptions(false);void dispatch({type:'select-subtitle-track',trackId:null});}}>Use</Button>}><p>Paste subtitle text in VTT or SRT format.</p><textarea className="tp-input pl-paste" aria-label="Subtitle text" rows={8} maxLength={2*1024*1024} value={captionText} onChange={e=>setCaptionText(e.target.value)}/></Sheet>}
  </div>;
}

const SkipIcon = ({ seconds, back = false }: { seconds: number; back?: boolean }) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
  {back ? <><path d="M3.5 12a8.5 8.5 0 1 0 2.8-6.3" /><path d="M3.5 3.5v4.5H8" /></> : <><path d="M20.5 12a8.5 8.5 0 1 1-2.8-6.3" /><path d="M20.5 3.5v4.5H16" /></>}
  <text x={back ? 12.5 : 11.5} y="15.2" textAnchor="middle" fontSize="7.5" fontWeight="700" fontFamily="-apple-system, BlinkMacSystemFont, Inter, sans-serif" fill="currentColor" stroke="none">{seconds}</text>
</svg>;
const PlayIcon = () => <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5z" /></svg>;
const PauseIcon = () => <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4.5" width="4" height="15" rx="1.2" /><rect x="14" y="4.5" width="4" height="15" rx="1.2" /></svg>;
