import { beginPlaybackGesture, closePlaybackAudio } from "./playback-audio";
import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Play,
  Plus,
  Check,
  X,
  ArrowRight,
  Smartphone,
  Settings,
  Cable,
  RefreshCw,
  Clock,
  Info,
  Pencil,
  Bell,
  Lock,
} from "lucide-react";
import ProfileEditor, { CodePrompt, ProfileFace } from "./ProfileEditor";
import { api, ApiError, errorMessage } from "./api";
import { Brand, Busy, Empty, Modal, MediaDetailsContext } from "./components";
import type {
  Auth,
  Connection,
  MediaItem,
  PlaybackSettings,
} from "./types";
import { clearSavedHomePreviews } from "./home-library";
import { clearScreens, scopeScreens } from "./screen-cache";
import useProfileLibrary from "./useProfileLibrary";
import useAccountPreferences from "./useAccountPreferences";
import { filterLibraryForYouTubeVisibility, visibleQueueNeighbors } from "./youtube-visibility";
import type { LibraryIdentity } from "./profile-library";
import { episodesPath, type EpisodeCatalog } from "./episodes";
import { itemKey } from "./types";
import { nextCopy } from "./duplicates";
import { dueReminder, readReminders, toggleReminder, writeReminders, type Reminder } from "./reminders";
import { clock, type Programme } from "./live-tv";
import { linkedScreens } from "./linked-screens";
import { LinkedNotice, useLinkedPlayback } from "./LinkedScreens";
import { idleRemotePlayback, type RemotePlayback } from "./remote-state";
import AuthScreen from "./Auth";
import "./live-indicator.css";
import "./phone.css";
import "./remote.css";
import { isTeslaRearScreen } from "./rear-screen";
import { isPhoneBrowser } from './phone-device';
import Navigation from './Navigation';
import { ACCENTS, profileAccent } from './design/theme';
import { firstAskThisSession, readStartupProfile } from './startup-profile';
import { takeShellAnswers } from "./shell-answers";
import { lazyPage, preloadWhenIdle } from "./lazy-page";
import useScreenPreferences from './useScreenPreferences';
import { reportScreen } from './screen-capabilities';
import { settingsTabFromUrl, type SettingsPage } from './settings/tabs';
import { serverQuality } from './media-servers';
const RearScreen = lazyPage(() => import("./RearScreen"));
const StremioSourcesDialog = lazyPage(() => import("./StremioSourcesDialog"));
const MediaDetails = lazyPage(() => import("./MediaDetails"));
const Player = lazyPage(() => import("./Player"));
const YouTubeHub = lazyPage(() => import("./YouTube"));
const Home = lazyPage(() => import("./Home"));
const LibraryBrowser = lazyPage(() => import("./LibraryBrowser"));
const SearchPage = lazyPage(() => import("./Search"));
const LiveTV = lazyPage(() => import("./LiveTV"));
const ChannelsDVR = lazyPage(() => import("./ChannelsDVR"));
const SettingsSheet = lazyPage(() => import("./settings/SettingsSheet"));
const MyList = lazyPage(() => import("./MyList"));
const Movies = lazyPage(() => import("./Movies"));
const DeviceApproval = lazyPage(() => import("./DeviceApproval"));
const Connections = lazyPage(() => import("./Connections"));
const Remote = lazyPage(() => import("./Remote"));
const PairRemote = lazyPage(() => import("./Remote").then(module => ({ default: module.PairRemote })));
type View =
  | "home"
  | "live"
  | "movies"
  | "series"
  | "list"
  | "history"
  | "apps"
  | "connections"
  | "remote"
  | "catalog";
function initialView(): View {
  const params = new URLSearchParams(location.search);
  if (params.has("remote")) return "remote";
  const view = params.get("view");
  return (
    [
      "home",
      "live",
      "movies",
      "series",
      "list",
      "history",
      "apps",
      "connections",
      "remote",
    ] as string[]
  ).includes(view || "")
    ? (view as View)
    : "home";
}
const startPage = { home: Home, live: LiveTV, movies: Movies, series: Movies, list: MyList, history: MyList, apps: YouTubeHub, connections: Connections, remote: Remote, catalog: LibraryBrowser }[initialView()];
export const startPageReady = startPage.preload().catch(() => {});
function useStableHandlers<T extends Record<string, (...args: any[]) => unknown>>(handlers: T): T {
  const latest = useRef(handlers);
  latest.current = handlers;
  return useState(() => Object.fromEntries(Object.keys(handlers).map(name => [name, (...args: unknown[]) => latest.current[name](...args)])) as T)[0];
}
export default function App() {
  const [rearScreen]=useState(()=>isTeslaRearScreen({userAgent:navigator.userAgent,width:screen.width,height:screen.height,pixelRatio:devicePixelRatio}));
  const [shell]=useState(()=>rearScreen?null:takeShellAnswers());
  const [phone]=useState(()=>isPhoneBrowser(navigator.userAgent,(navigator as Navigator & {userAgentData?:{mobile?:boolean}}).userAgentData?.mobile));
  const [screenPaired,setScreenPaired]=useState(false);
  const [remoteLoadId,setRemoteLoadId]=useState(0);
  const [approval, setApproval] = useState(() => {
    const id = new URLSearchParams(location.search).get("approve");
    const token = new URLSearchParams(location.hash.slice(1)).get("token");
    return id && token ? { id, token } : null;
  });
  const [auth, setAuth] = useState<Auth | null>(shell?.auth ?? null),
    [fatal, setFatal] = useState(""),
    [preview, setPreview] = useState(false);
  const [view, setView] = useState<View>(initialView),
    [settingsTab, setSettingsTab] = useState<SettingsPage | null>(() => settingsTabFromUrl(location.search)),
    [connections, setConnections] = useState<Connection[]>(shell?.connections ?? []),
    [selectedConnection, setSelectedConnection] = useState<Connection | null>(
      null,
    ),
    [kind, setKind] = useState("all");
  const [search, setSearch] = useState(""),
    [query, setQuery] = useState(""),
    [searchOpen, setSearchOpen] = useState(false),
    [player, setPlayer] = useState<MediaItem | null>(null),
    [playerDock, setPlayerDock] = useState<HTMLElement | null>(null),
    [playerExpanded, setPlayerExpanded] = useState(false),
    [playerSettings,setPlayerSettings]=useState<PlaybackSettings>({}),
    [seriesEpisodes,setSeriesEpisodes]=useState<MediaItem[]>([]),
    [episodesLoading,setEpisodesLoading]=useState(false),
    [episodesError,setEpisodesError]=useState(""),
    [previousEpisode,setPreviousEpisode]=useState<MediaItem|undefined>(),
    [nextEpisode, setNextEpisode] = useState<MediaItem | undefined>(),
    [playerIdentity, setPlayerIdentity] = useState<LibraryIdentity | null>(null),
    [details, setDetails] = useState<MediaItem | null>(null),
    [stremioTitle, setStremioTitle] = useState<MediaItem | null>(null),
    [profileOpen, setProfileOpen] = useState(false),
    [profileMode, setProfileMode] = useState<'pick' | 'add' | 'edit'>('pick'),
    [profileName, setProfileName] = useState(""),
    [profileBusy, setProfileBusy] = useState(false),
    [initialConnection, setInitialConnection] = useState<string | undefined>(),
    [toast, setToast] = useState(""),
    [pairOpen, setPairOpen] = useState(false),
    [roomId, setRoomId] = useState(""),
    [controllerRoom,setControllerRoom]=useState("");
  const [deleteProfileId,setDeleteProfileId]=useState<string|null>(null);
  const [editProfileId, setEditProfileId] = useState<string | null>(null), [editParental, setEditParental] = useState(false), [arranging, setArranging] = useState<'home' | 'live' | null>(null);
  const arranged = useCallback(() => setArranging(null), []);
  const [householdCode, setHouseholdCode] = useState(false);
  const [codeAsk, setCodeAsk] = useState<{ title: string; note?: string; run: (code: string) => Promise<void> } | null>(null);
  const [pickerRound, setPickerRound] = useState(0);
  const needsProfile = !!auth?.user && auth.scope !== 'remote' && !auth.activeProfileId;
  const withCode = useCallback((send: (householdCode?: string) => Promise<void>) => send().catch(reason => {
    if (!(reason instanceof ApiError) || reason.code !== 'household_code') throw reason;
    setCodeAsk({ title: 'Household code', note: 'Connecting to this screen changes the profile.', run: async code => { await send(code); setCodeAsk(null); } });
  }), []);
  const settingsUnlocked = useRef(false);
  const switchedDetails = useRef(''), detailsKey = useRef('');
  if (!details) switchedDetails.current = '';
  else if (itemKey(details) !== switchedDetails.current) detailsKey.current = itemKey(details);
  const seriesOpenRequest=useRef<AbortController|null>(null);
  useEffect(()=>()=>seriesOpenRequest.current?.abort(),[auth?.activeProfileId]);
  const remoteSnapshot = useRef<{key:string;state:RemotePlayback}|null>(null);
  const remoteMode=!rearScreen&&(auth?.scope==='remote'||auth?.deviceMode==='remote'||view==='remote');
  const activeRemoteRoom=remoteMode ? auth?.remoteRoomId || controllerRoom : controllerRoom;
  const reportingUser=auth?.user && !needsProfile && auth.scope!=='remote' && !remoteMode ? auth.user.id : null;
  const screenNeeded=!!player||!!details;
  useLayoutEffect(()=>{
    const report=async()=>{await reportScreen(reportingUser)?.catch(()=>{});};
    if(reportingUser&&!screenNeeded)return preloadWhenIdle([report],0);
    void report();
  },[reportingUser,screenNeeded]);
  const bootRequest=useRef<Promise<Auth>|null>(null);
  const [remoteLink]=useState(()=>new URLSearchParams(location.search).has("remote")&&new URLSearchParams(location.hash.slice(1)).has("token"));
  const [connectionsReady, setConnectionsReady] = useState(!!shell?.connections), [connectionsError, setConnectionsError] = useState("");
  const activeLibraryRef=useRef("");
  const shellConnections=useRef(!!shell?.connections);
  activeLibraryRef.current=`${auth?.user?.id||""}:${auth?.activeProfileId||""}`;
  const [epg, setEpg] = useState<
      | { title: string; start: string; end: string; description?: string }[]
      | null
    >(null),
    [epgItem, setEpgItem] = useState<MediaItem | null>(null),
    [epgError, setEpgError] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const playerDockRef = useRef<HTMLElement | null>(null);
  playerDockRef.current = playerDock;
  const dockRequest = useRef<HTMLElement | null>(null);
  useEffect(() => { dockRequest.current = null; }, [playerDock]);
  const signedIn = !!auth?.user && !needsProfile && (!rearScreen || auth?.scope!=='remote');
  const [browseCategory,setBrowseCategory]=useState('');
  const [browseParent,setBrowseParent] = useState<MediaItem|undefined>();
  const [youtubeChannel,setYouTubeChannel] = useState<{id:string;title:string}|undefined>();
  const activeProfile = auth?.profiles?.find(
    (p) => p.id === auth.activeProfileId,
  );
  scopeScreens(auth?.user ? JSON.stringify([auth.user.id, auth.activeProfileId, activeProfile]) : "");
  const canManageSources = !!auth?.user && !activeProfile?.kids && (auth.user.canManageConnections ?? auth.user.role === "owner");
  const [screenPreferences] = useScreenPreferences();
  const dvrScreen = view === "catalog" && selectedConnection?.type === "channels" && (!browseParent || ["channels:live", "channels:recordings"].includes(browseParent.id));
  useEffect(() => { document.documentElement.dataset.theme = "dark"; }, []);
  const tint = profileAccent(activeProfile?.color);
  useEffect(() => { document.documentElement.style.setProperty("--tint", tint); }, [tint]);
  const recordingsConnection = connections.find(c => c.type === "channels");
  const showToast = useCallback((text: string) => setToast(text), []);
  const onPreferencesError = useCallback((reason: unknown) => showToast(errorMessage(reason)), [showToast]);
  const { preferences, ready: preferencesReady, busy: preferencesBusy, reloadPreferences, updatePreferences } = useAccountPreferences({
    userId: needsProfile ? undefined : auth?.user?.id,
    canWrite: auth?.scope !== 'remote',
    onError: onPreferencesError,
    loaded: shell?.preferences,
  });
  const hideYouTubeShorts = !!auth?.user && (!preferencesReady || !!preferences.hideYouTubeShorts);
  const { library: rawLibrary, libraryIdentity, loadLibrary, favorite, star, updateQueue, saveLibraryProgress } = useProfileLibrary({
    userId: auth?.user?.id,
    profileId: auth?.activeProfileId,
    connections,
    onToast: showToast,
    loaded: shell?.library,
  });
  const library = useMemo(() => filterLibraryForYouTubeVisibility(rawLibrary, hideYouTubeShorts, connections), [rawLibrary, hideYouTubeShorts, connections]);
  const playerProfileId = playerIdentity?.profileId || null;
  const favorites = useMemo(
    () => new Set([...library.favorites,...(library.queue||[])].map(itemKey)),
    [library.favorites,library.queue],
  );
  const reloadConnections = useCallback(async () => {
    const identity=activeLibraryRef.current;
    try {
      const r = await api<{ connections: Connection[] }>("/connections");
      if(identity!==activeLibraryRef.current)return;
      setConnections(previous=>JSON.stringify(previous)===JSON.stringify(r.connections)?previous:r.connections); setConnectionsError("");
    } catch (e) { if(identity===activeLibraryRef.current)setConnectionsError(errorMessage(e)); throw e; }
    finally { if(identity===activeLibraryRef.current)setConnectionsReady(true); }
  }, []);
  useEffect(() => {
    if (auth && !auth.user) try { clearSavedHomePreviews(localStorage); } catch { return; }
  }, [auth]);
  const reloadAuth = useCallback(async () => {
    setAuth(await api<Auth>("/auth/status"));
  }, []);
  const askedWho = useRef(false);
  useLayoutEffect(() => {
    if (askedWho.current || rearScreen || remoteMode || !auth?.user || auth.scope === "remote" || needsProfile || (auth.profiles?.length || 0) < 2) return;
    askedWho.current = true;
    if (!firstAskThisSession(auth.user.id)) return;
    const preferred = auth.profiles.find(p => p.id === readStartupProfile(auth.user!.id));
    const current = auth.profiles.find(p => p.id === auth.activeProfileId);
    if (preferred && (preferred.id === current?.id || (!preferred.locked && !current?.kids))) {
      if (preferred.id !== current?.id) void api(`/profiles/${preferred.id}/select`, {}).then(() => reloadAuth()).catch(() => setProfileOpen(true));
      return;
    }
    setProfileOpen(true);
  }, [auth, rearScreen, remoteMode, reloadAuth]);
  const refreshManagedConnections = useCallback(async () => {
    clearScreens();
    await reloadConnections();
    await loadLibrary();
  }, [reloadConnections, loadLibrary]);
  const finishRemoteApproval=useCallback((value:Auth)=>{
    setAuth(value);setControllerRoom(value.remoteRoomId||"");setApproval(null);setView("remote");
    history.replaceState(null,"",`${location.pathname}?view=remote`);
  },[]);
  const disconnectRearRemote=useCallback(async()=>{
    const result=await api<{roomId:string}>("/remote/screen/disconnect",{roomId});
    setPlayer(null);setScreenPaired(false);setRoomId(result.roomId);
  },[roomId]);
  useEffect(()=>{if(rearScreen&&!screenPaired)setPlayer(null);},[rearScreen,screenPaired]);
  useEffect(() => {
    if(shell)return;
    let stopped=false;
    if(!bootRequest.current)bootRequest.current=(async()=>{
      const code=new URLSearchParams(location.search).get('remote');
      const token=new URLSearchParams(location.hash.slice(1)).get('token');
      if(code&&token){
        let value:Auth|undefined;
        await withCode(async householdCode=>{
          value=await api<Auth & {roomId:string}>('/auth/remote/redeem',{code,token,householdCode});
          const url=new URL(location.href);url.searchParams.delete('remote');url.searchParams.set('view','remote');url.hash='';history.replaceState(null,'',url.pathname+url.search);
          if(householdCode)setAuth(value);
        });
        if(value)return value;
      }
      return api<Auth>('/auth/status');
    })();
    bootRequest.current.then(value=>{if(!stopped)setAuth(value);}).catch(e=>{if(!stopped)setFatal(errorMessage(e));});
    return()=>{stopped=true;};
  }, []);
  useEffect(()=>{
    if(!rearScreen || !fatal)return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    const retry=async()=>{
      try{
        const value=await api<Auth>('/auth/status',undefined,undefined,controller.signal);
        if(!controller.signal.aborted){setAuth(value);setFatal('');}
      }catch{if(!controller.signal.aborted)timer=setTimeout(retry,15000);}
    };
    timer=setTimeout(retry,2500);
    return()=>{controller.abort();clearTimeout(timer);};
  },[rearScreen,fatal]);
  useEffect(()=>{
    if(!signedIn||remoteMode||approval){setRoomId('');return;}
    const controller=new AbortController();
    void api<{roomId:string}>('/remote/screen',{},undefined,controller.signal).then(value=>{if(!controller.signal.aborted)setRoomId(value.roomId);}).catch(e=>{if(!controller.signal.aborted)showToast(errorMessage(e));});
    return()=>controller.abort();
  },[signedIn,auth?.user?.id,auth?.activeProfileId,remoteMode,approval,showToast]);
  const exitRemote=useCallback(async()=>{
    if(auth?.scope==='remote')await api('/auth/logout',{});
    else await api('/remote/disconnect',{});
    setControllerRoom('');setView('home');history.replaceState(null,'',location.pathname);await reloadAuth();
  },[auth?.scope,reloadAuth]);
  useEffect(() => {
    if (!signedIn) {
      setConnections([]); setConnectionsReady(false); setConnectionsError("");
      return;
    }
    void Promise.all([shellConnections.current ? undefined : reloadConnections(), loadLibrary()]).catch((e) =>
      showToast(errorMessage(e)),
    );
  }, [
    signedIn,
    auth?.user?.id,
    auth?.activeProfileId,
    reloadConnections,
    loadLibrary,
    showToast,
  ]);
  useEffect(() => {
    if (!signedIn) return;
    const refreshWhenVisible = () => {
      if (document.visibilityState !== "visible") return;
      void reloadAuth().catch(()=>{});
      void reloadPreferences();
      void loadLibrary().catch(() => {});
    };
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [signedIn, loadLibrary, reloadAuth, reloadPreferences]);
  const plexConnectionKey=connections.filter(c=>c.type==='plex').map(c=>c.id).join(',');
  useEffect(()=>{const first=shellConnections.current;shellConnections.current=false;if(signedIn&&plexConnectionKey&&!first)void loadLibrary().catch(()=>{});},[signedIn,plexConnectionKey,auth?.activeProfileId,loadLibrary]);
  useEffect(() => {
    setNextEpisode(undefined);setPreviousEpisode(undefined);setSeriesEpisodes([]);setEpisodesError('');setEpisodesLoading(false);
    if (!signedIn || player?.type !== "episode" || !player.connectionId) return;
    const controller = new AbortController();setEpisodesLoading(true);
    void api<EpisodeCatalog>(
      episodesPath(player),undefined,undefined,controller.signal,
    ).then(result=>{if(!controller.signal.aborted){setNextEpisode(result.next||undefined);setPreviousEpisode(result.previous||undefined);setSeriesEpisodes(result.items);}})
      .catch(e=>{if(!controller.signal.aborted)setEpisodesError(errorMessage(e));})
      .finally(()=>{if(!controller.signal.aborted)setEpisodesLoading(false);});
    return()=>controller.abort();
  },[signedIn,player?.id,player?.connectionId,player?.type]);
  async function updateYouTubeShorts(hideYouTubeShorts: boolean) {
    await updatePreferences({ hideYouTubeShorts });
  }
  async function updatePlexDirectPlay(plexDirectPlay: boolean) {
    await updatePreferences({ plexDirectPlay });
  }
  useEffect(() => {
    const id = setTimeout(() => {
      setQuery(search.trim());

    }, 300);
    return () => clearTimeout(id);
  }, [search]);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(""), 6500);
    return () => clearTimeout(id);
  }, [toast]);
  const reminderIdentity = auth?.user ? `${auth.user.id}:${auth.activeProfileId}` : "";
  const [reminders, setReminders] = useState<Reminder[]>([]), [reminderNow, setReminderNow] = useState(() => Date.now() / 1000);
  const reminderStore = () => { try { return localStorage; } catch { return undefined; } };
  useEffect(() => { setReminders(reminderIdentity ? readReminders(reminderIdentity, reminderStore(), Date.now() / 1000) : []); }, [reminderIdentity]);
  useEffect(() => {
    if (!reminders.length) return;
    const id = setInterval(() => setReminderNow(Date.now() / 1000), 15_000);
    return () => clearInterval(id);
  }, [reminders.length]);
  const saveReminders = (list: Reminder[]) => { setReminders(list); if (reminderIdentity) writeReminders(reminderIdentity, list, reminderStore()); };
  const remind = (channel: MediaItem, programme: Programme) => {
    const next = toggleReminder(reminders, channel, programme), on = next.length > reminders.length;
    saveReminders(next);
    showToast(on ? `Reminder set: ${programme.title} at ${clock(programme.start)} on ${channel.title}.` : `Reminder removed for ${programme.title}.`);
  };
  const due = dueReminder(reminders, reminderNow);
  const dismissReminder = (key: string) => saveReminders(reminders.filter(r => r.key !== key));
  useEffect(() => {
    if (searchOpen) searchRef.current?.focus();
  }, [searchOpen]);
  useEffect(() => {
    if (!signedIn) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || target?.closest('input,textarea,select,[contenteditable="true"]')) return;
      event.preventDefault(); setSearchOpen(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [signedIn]);
  useEffect(() => {
    if (!signedIn || remoteMode) return;
    const stopSearch = rearScreen ? undefined : preloadWhenIdle([SearchPage.preload], 0);
    const pages = rearScreen ? [Player] : [LiveTV, Movies, MediaDetails, Player, MyList, SettingsSheet, YouTubeHub, LibraryBrowser];
    const stopPages = preloadWhenIdle([...pages.map(page => page.preload), () => import("./tesplayer-adapter")], 1500);
    return () => { stopSearch?.(); stopPages(); };
  }, [signedIn, remoteMode, rearScreen]);
  useEffect(() => {
    const restoreView = () => {
      setView(initialView());
      setSettingsTab(settingsTabFromUrl(location.search));
      setBrowseParent(undefined);
      setSearch("");
      setQuery("");
      setSearchOpen(false);
    };
    window.addEventListener("popstate", restoreView);
    return () => window.removeEventListener("popstate", restoreView);
  }, []);
  useEffect(() => {
    if (!roomId || !signedIn || remoteMode || approval) return;
    const events = new EventSource(
      `/api/remote/events?roomId=${encodeURIComponent(roomId)}`,
    );
    events.onmessage = (e) => {
      try {
        const command = JSON.parse(e.data);
        if(command.command === "queue-changed") {void loadLibrary().catch(()=>{});return;}
        if(command.command === "load" && command.item) { setPlayerIdentity(libraryIdentity);setRemoteLoadId(n=>n+1);setPlayerSettings(command.settings || {});setPlayer(command.item);void loadLibrary().catch(()=>{});return;}
        window.dispatchEvent(
          new CustomEvent("aperture:remote", { detail: command }),
        );
      } catch {
      }
    };
    events.addEventListener("paired", () => {
      setScreenPaired(true);
      setPairOpen(false);
      showToast("Phone remote connected. Choose a video on your phone.");
    });
    events.addEventListener("ready",event=>{
      try{setScreenPaired(JSON.parse((event as MessageEvent).data).paired===true);}catch{}
    });
    events.addEventListener("linked", event => linkedScreens.receive((event as MessageEvent).data));
    events.onerror = () =>
      !rearScreen&&showToast(
        "Reconnecting your phone remote…",
      );
    return () => events.close();
  }, [roomId, signedIn, showToast, auth?.activeProfileId,libraryIdentity,loadLibrary,rearScreen,remoteMode,approval]);
  useEffect(() => {
    if (!roomId || !signedIn || remoteMode || approval) return;
    const controller = new AbortController();
    let pending = false, reported = false;
    const publish = async () => {
      if (pending) return;
      pending = true;
      const state = player && remoteSnapshot.current?.key === itemKey(player) ? remoteSnapshot.current.state : {...idleRemotePlayback, phase: player ? 'loading' as const : 'idle' as const};
      try { await api('/remote/state', {roomId, item:player, state}, undefined, controller.signal); reported=false; }
      catch (reason) { if (!controller.signal.aborted && !reported) {reported=true;showToast(errorMessage(reason));} }
      finally { pending = false; }
    };
    void publish();
    const timer = window.setInterval(publish, 1000);
    return () => {controller.abort(); window.clearInterval(timer);};
  }, [roomId, signedIn, player, showToast,remoteMode,approval]);
  const following = useLinkedPlayback({
    identity: signedIn && !needsProfile && !remoteMode && !approval && !fatal ? `${auth?.user?.id}:${auth?.activeProfileId}` : "",
    rear: rearScreen, player, sourceId: playerSettings.sourceId,
    onOpen: (item, sourceId) => {
      const known = [...rawLibrary.progress.map(p => p.item), ...rawLibrary.favorites, ...(rawLibrary.queue || [])].find(entry => itemKey(entry) === itemKey(item));
      setDetails(null); setPlayerIdentity(libraryIdentity); setPlayerDock(null); setPlayerExpanded(false);
      setPlayerSettings(sourceId || item.providerType === "stremio" ? { sourceId: sourceId || "auto" } : {});
      if (rearScreen) setRemoteLoadId(n => n + 1);
      setPlayer({ ...item, poster: known?.poster ?? item.poster, backdrop: known?.backdrop ?? item.backdrop });
    },
  });
  function navigate(next: View) {
    if(signedIn && ['history','list'].includes(next))void loadLibrary().catch(e=>showToast(errorMessage(e)));
    setBrowseParent(undefined);
    if(next === "apps") setYouTubeChannel(undefined);
    setView(next);
    const params = new URLSearchParams(location.search);
    params.set("view", next);
    if (next !== "remote") params.delete("remote");
    params.delete("section");
    const url = `${location.pathname}?${params}${location.hash}`;
    if (url !== `${location.pathname}${location.search}${location.hash}`) history.replaceState(history.state, "", url);
    setSearch("");
    setQuery("");



    setSearchOpen(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  function editProfile(id: string, parental = false) {
    setEditParental(parental); setEditProfileId(id);
    void api<{ householdCode: boolean }>("/profiles").then(r => setHouseholdCode(r.householdCode)).catch(() => {});
  }
  function showSettings(tab: SettingsPage | null) {
    if (tab && activeProfile?.kids && !settingsUnlocked.current) {
      setCodeAsk({ title: "Household code", note: "Settings need the household code on a kids profile.", run: async code => {
        await api("/account/household-code/check", { code }); settingsUnlocked.current = true; setCodeAsk(null); showSettings(tab);
      } });
      return;
    }
    setSettingsTab(tab);
    const params = new URLSearchParams(location.search);
    params.delete("section");
    if (params.get("view") === "settings") params.set("view", view);
    if (tab) params.set("settings", tab); else params.delete("settings");
    history.replaceState(history.state, "", `${location.pathname}${params.size ? `?${params}` : ""}${location.hash}`);
  }
  function openFullscreen() {
    const returnUrl = new URL('/', location.origin);
    returnUrl.searchParams.set('view', view);
    location.assign(`https://www.youtube.com/redirect?q=${encodeURIComponent(returnUrl.href)}`);
  }
  function pairPhone() {
    if (!signedIn) { showToast("Sign in to pair your phone."); return; }
    beginPlaybackGesture();
    setPairOpen(true);
  }
  function signIn() {
    setPreview(false);
    setPlayer(null);
    setControllerRoom("");
    setRoomId("");
    closePlaybackAudio();
    const params = new URLSearchParams(location.search);
    params.delete("preview");
    history.replaceState(
      null,
      "",
      `${location.pathname}${params.size ? `?${params}` : ""}${location.hash}`,
    );
  }
  function browse(c: Connection) {
    setBrowseParent(undefined); setYouTubeChannel(undefined);setBrowseCategory('');
    setSelectedConnection(c);


    setKind("all");


    setSearch("");
    setView(c.type === "youtube" ? "apps" : "catalog");
    window.scrollTo({ top: 0 });
  }
  function connect(type?: string) {
    if (!signedIn) {
      if (preview) {
        showToast("Sign in to save your connections.");
      }
      setPreview(false);
      return;
    }
    setInitialConnection(type);
    showSettings("sources");
  }
  const saveProgress = useCallback(
    (item: MediaItem, seconds: number, duration: number, state: "playing" | "paused" | "stopped" | "reset" = "stopped") => {
      if (signedIn && playerIdentity) void saveLibraryProgress(playerIdentity, item, seconds, duration, state);
    },
    [signedIn, playerIdentity, saveLibraryProgress],
  );
  useEffect(()=>{setControllerRoom("");setRoomId("");setScreenPaired(false);},[auth?.user?.id,auth?.activeProfileId]);
  function inspect(item:MediaItem) {seriesOpenRequest.current?.abort();setDetails(item);}
  function open(item: MediaItem, settings:PlaybackSettings = {}) {
    seriesOpenRequest.current?.abort(); dockRequest.current = null;
    if(item.unavailable) { showToast("This Watchlist title is not available on your Plex server."); return; }
    if(item.type==='series') {
      if(!rearScreen)beginPlaybackGesture();
      const controller=new AbortController(),identity=activeLibraryRef.current;seriesOpenRequest.current=controller;
      void api<EpisodeCatalog>(episodesPath(item),undefined,undefined,controller.signal).then(({items})=>{
        if(controller.signal.aborted||identity!==activeLibraryRef.current)return;
        const recent=library.progress.find(p=>p.seconds>0&&(!p.duration||p.seconds/p.duration<.97)&&items.some(i=>itemKey(i)===itemKey(p.item)));
        const episode=items.find(i=>recent&&itemKey(i)===itemKey(recent.item))||items.find(i=>(i.resumeSeconds||0)>0&&!i.watched)||items.find(i=>!i.watched&&!library.progress.some(p=>itemKey(p.item)===itemKey(i)&&p.duration>0&&p.seconds/p.duration>=.97))||items[0];
        if(episode)open(episode,settings);else showToast('No episodes available for this series.');
      }).catch(e=>{if(!controller.signal.aborted)showToast(errorMessage(e));});return;
    }
    if (item.type === "folder") {
      setBrowseParent(item);
      if (item.connectionId) {
        const connection = connections.find((c) => c.id === item.connectionId);
        if (connection) setSelectedConnection(connection);
        setView("catalog");


        setSearch(""); setQuery(""); setSearchOpen(false);

      }
      return;
    }
    if ((item.providerType === 'stremio' || connections.some(c => c.id === item.connectionId && c.type === 'stremio')) && !settings.sourceId) { setStremioTitle(item); return; }
    if(activeRemoteRoom) {
      void api('/remote/command',{roomId:activeRemoteRoom,command:'load',item,settings:{sourceId:settings.sourceId}}).then(()=>showToast(`Opening ${item.title} on your paired screen.`)).catch(e=>showToast(errorMessage(e)));return;
    }
    if(remoteMode){showToast("Connect a screen before choosing a title.");return;}
    if(!rearScreen)beginPlaybackGesture(item);
    setPlayerIdentity(libraryIdentity);
    setPlayerSettings(settings);
    setPlayerDock(null);
    setPlayer(item);
  }
  function previewLive(item: MediaItem, dock: HTMLElement) {
    if (activeRemoteRoom || remoteMode || rearScreen) { open(item); return; }
    if (player && itemKey(player) === itemKey(item) && playerDock === dock) return;
    open(item);
    dockRequest.current = dock;
    setPlayerDock(dock);
    setPlayerExpanded(false);
  }
  function stopPreview() {
    if (!playerDockRef.current && !dockRequest.current) return;
    playerDockRef.current = dockRequest.current = null;
    setPlayer(null); setPlayerDock(null); setPlayerExpanded(false); closePlaybackAudio();
  }
  async function guide(item: MediaItem) {
    setEpgItem(item);
    setEpg(null);
    setEpgError("");
    try {
      const r = await api<{
        programs: {
          title: string;
          start: string;
          end: string;
          description?: string;
        }[];
      }>(
        `/epg?connectionId=${encodeURIComponent(item.connectionId || "")}&itemId=${encodeURIComponent(item.id)}`,
      );
      setEpg(r.programs);
    } catch (e) {
      setEpgError(errorMessage(e));
    }
  }
  const homeActions = useStableHandlers({ onReloadConnections: reloadConnections, onOpen: open, onFavorite: favorite, onDetails: inspect, onConnect: connect,
    onNavigate: (next: View) => next === "connections" ? showSettings("sources") : navigate(next),
    onBrowse: (c: Connection, parent?: MediaItem, nextKind?: string, channel?: {id:string;title:string}, category?: string) => { browse(c); if (parent) open(parent); else if (nextKind) setKind(nextKind); if(channel) setYouTubeChannel(channel);if(category)setBrowseCategory(category); },
    onUnavailable: () => showToast("Crunchyroll does not currently provide a supported in-app playback integration for TesPlay."),
  });
  const tileActions = { onOpen: open, onDetails: inspect, onFavorite: favorite, saved: (item: MediaItem) => favorites.has(itemKey(item)), onGuide: guide };
  const stremioPicker = stremioTitle && <Suspense fallback={<Busy label="Finding Stremio sources…"/>}><StremioSourcesDialog key={itemKey(stremioTitle)} item={stremioTitle} onClose={()=>setStremioTitle(null)} onPlay={sourceId=>{const item=stremioTitle;setStremioTitle(null);open(item,{sourceId});}}/></Suspense>;
  const queueNavigation = player ? visibleQueueNeighbors(rawLibrary.queue || [], player, hideYouTubeShorts, connections, rawLibrary.progress) : null;
  const followed: { episodes?: MediaItem[]; episodesLoading?: boolean; episodesError?: string; next?: MediaItem; previous?: MediaItem; onNext?: (item: MediaItem) => void } = following ? { episodes: [], episodesLoading: false, episodesError: '', next: undefined, previous: undefined, onNext: undefined } : {};
  const playerView=player&&<Suspense fallback={rearScreen?<div className="rear-opening-player"><Busy label="Opening player"/></div>:<Busy label="Opening player"/>}>
    <Player key={rearScreen?`${playerProfileId}:remote:${remoteLoadId}`:playerProfileId||"player"}
      item={player} remoteOnly={rearScreen} settings={playerSettings}
      episodes={seriesEpisodes} episodesLoading={episodesLoading} episodesError={episodesError}
      previous={preferencesReady ? (queueNavigation?.inQueue ? queueNavigation.previous : previousEpisode) : undefined}
      linked={following}
      resume={(()=>{const together=linkedScreens.startPosition();if(together!==undefined)return together;const saved=rawLibrary.progress.find(p=>itemKey(p.item)===itemKey(player));return saved?(saved.duration>0&&saved.seconds/saved.duration<.97?saved.seconds:0):(player.resumeSeconds||0);})()}
      canTranscode={connections.some(c=>c.id===player.connectionId&&serverQuality(c.type))&&preferences.plexDirectPlay===false}
      dock={playerDock} docked={!!playerDock && !playerExpanded} onExpand={()=>setPlayerExpanded(true)}
      onClose={()=>{
        if(playerDock&&playerExpanded&&playerDock.isConnected){setPlayerExpanded(false);return;}
        setPlayer(null);setPlayerDock(null);setPlayerExpanded(false);if(!rearScreen)closePlaybackAudio();}}
      onRemoteState={state=>{remoteSnapshot.current={key:itemKey(player),state};}}
      onProgress={saveProgress}
      next={preferencesReady ? (queueNavigation?.inQueue ? queueNavigation.next : nextEpisode) : undefined}
      autoPlayNext={!!queueNavigation?.inQueue || screenPreferences.playNextEpisode}
      onNext={item=>open(item,{sourceId:'auto'})}
      {...followed}
      onFailed={()=>{const next=nextCopy(player);if(!next)return;showToast(`${player.source} couldn't play ${player.title}. Trying the copy from ${next.source}.`);open(next);}}/>
  </Suspense>;
  const closeProfiles = () => { setProfileOpen(false); setProfileMode('pick'); setProfileName(''); setPickerRound(n => n + 1); };
  const profilePicker = auth?.user && (profileOpen || needsProfile) && (
        <Modal key={pickerRound} title="Profiles" onClose={closeProfiles} className="tp pf-full" header={<></>}>
          {!needsProfile && <button type="button" className="pf-close" aria-label="Close" onClick={closeProfiles}><X aria-hidden="true" /></button>}
          <h1 className="pf-title">{profileMode === 'edit' ? 'Edit profiles' : 'Who’s watching?'}</h1>
          <ul className="pf-grid" aria-label="Who’s watching?">
            {auth.profiles.map((p) => {
              const current = p.id === auth.activeProfileId;
              const editing = profileMode === 'edit';
              return <li className="pf-cell" key={p.id}>
                <button type="button" className="pf-face" aria-current={current || undefined} disabled={profileBusy}
                  aria-label={editing ? `Edit ${p.name}` : current ? `${p.name}, watching now` : `Switch to ${p.name}${p.locked ? ', locked' : ''}`}
                  onClick={async () => {
                    if (current && profileMode !== 'edit') { setProfileOpen(false); return; }
                    if (profileMode === 'edit') { editProfile(p.id); return; }
                    const select = async (code?: string) => {
                      await api(`/profiles/${p.id}/select`, code ? { code } : {});
                      settingsUnlocked.current = false;
                      askedWho.current = true;
                      firstAskThisSession(auth.user!.id);
                      await reloadAuth();
                      setProfileOpen(false); setCodeAsk(null);
                      setPlayer(null);
                      if (!needsProfile) setView("home");
                    };
                    if (p.locked || activeProfile?.kids) { setCodeAsk({ title: `Open ${p.name}`, note: p.locked ? "This profile is locked with the household code." : "Leaving a kids profile needs the household code.", run: select }); return; }
                    setProfileBusy(true);
                    try {
                      await select();
                    } catch (e) {
                      showToast(errorMessage(e));
                    } finally {
                      setProfileBusy(false);
                    }
                  }}>
                  <ProfileFace profile={p}>
                    {editing ? <span className="pf-badge"><Pencil /></span> : current ? <span className="pf-badge"><Check /></span> : p.locked && <span className="pf-lock"><Lock /></span>}
                  </ProfileFace>
                  <span className="pf-name">{p.name}</span>
                </button>
              </li>;
            })}
            {profileMode !== 'edit' && !needsProfile && <li className="pf-cell">
              <button type="button" className="pf-face" aria-expanded={profileMode === 'add'} onClick={() => setProfileMode(mode => mode === 'add' ? 'pick' : 'add')}>
                <span className="pf-avatar pf-plus" aria-hidden="true"><Plus /></span>
                <span className="pf-name">Add</span>
              </button>
            </li>}
          </ul>
          {profileMode === 'add' && <form className="pf-addform"
            onSubmit={async (e) => {
              e.preventDefault();
              setProfileBusy(true);
              try {
                await api("/profiles", { name: profileName, color: ACCENTS[auth.profiles.length % ACCENTS.length] });
                await reloadAuth();
                setProfileName("");
                setProfileMode('pick');
              } catch (err) {
                showToast(errorMessage(err));
              } finally {
                setProfileBusy(false);
              }
            }}>
            <input className="tp-input" autoFocus required value={profileName} onChange={(e) => setProfileName(e.target.value)} placeholder="Name" aria-label="New profile name" maxLength={40} />
            <button type="submit" className="tp-btn small" disabled={profileBusy || !profileName.trim()}>Add</button>
          </form>}
          {profileMode === 'edit' && <p className="pf-note">Tap a profile to edit it.</p>}
          <div className="pf-actions">
            {needsProfile ? <button type="button" className="pf-action" onClick={() => void api('/auth/logout', {}).then(reloadAuth).catch(e => showToast(errorMessage(e)))}>Sign out</button> : <>
            <button type="button" className="pf-action" onClick={() => { setProfileOpen(false); setProfileMode('pick'); showSettings("root"); }}><Settings aria-hidden="true" />Settings</button>
            <button type="button" className="pf-action" aria-pressed={profileMode === 'edit'} onClick={() => setProfileMode(mode => mode === 'edit' ? 'pick' : 'edit')}>{profileMode === 'edit' ? <><Check aria-hidden="true" />Done</> : <><Pencil aria-hidden="true" />Edit</>}</button>
            </>}
          </div>
        </Modal>
  );
  const codePrompt = codeAsk && <CodePrompt title={codeAsk.title} note={codeAsk.note} onClose={() => setCodeAsk(null)} onCode={codeAsk.run} />;
  if (rearScreen)return <><Suspense fallback={<div className="boot"><Brand/></div>}><RearScreen auth={auth} roomId={roomId} paired={screenPaired} onPairState={setScreenPaired} onAuth={setAuth} onDisconnect={disconnectRearRemote} serverError={fatal}/></Suspense><LinkedNotice hidden={!!player || needsProfile}/>{playerView}{stremioPicker}{profilePicker}{codePrompt}</>;
  if (fatal)
    return (
      <div className="fatal">
        <Brand />
        <Empty title={remoteLink?"This remote link couldn’t connect":"Your server is taking a moment"}>
          {fatal}
          <br />
          {remoteLink?"Scan a new QR code from your screen.":"Start the TesPlay server, then refresh."}
        </Empty>
        <button className="button primary" onClick={() => location.reload()}>
          <RefreshCw size={17} />
          Try again
        </button>
      </div>
    );
  if (!auth)
    return (
      <div className="boot">
        <Brand />
        <Busy label="Opening your cinema" />
      </div>
    );
  if (!auth.user)
    return (
      <AuthScreen
        auth={auth}
        onAuth={(a) => {
          setAuth(a);
          setPreview(false);
        }}
      />
    );
  if (approval && auth.user && !rearScreen)
    return (
      <Suspense fallback={<Busy label="Opening your cinema" />}><DeviceApproval
        {...approval}
        onRemoteConnected={finishRemoteApproval}
        onDone={() => {
          history.replaceState(null, "", location.pathname);
          setApproval(null);
          setView("home");
        }}
      /></Suspense>
    );
  if (needsProfile) return <div className="boot"><Brand />{profilePicker}{codePrompt}{toast && <div className="toast" role="status">{toast}</div>}</div>;
  if(remoteMode)return <><Suspense fallback={<Busy label="Opening your cinema" />}><Remote withCode={withCode} hideYouTubeShorts={hideYouTubeShorts} key={auth.activeProfileId} auth={auth} onAuth={setAuth} onExit={exitRemote} onSessionLost={reloadAuth} room={activeRemoteRoom} setRoom={setControllerRoom} connections={connections} library={rawLibrary} onOpen={open} onFavorite={favorite} onStar={star} onAddQueue={item=>updateQueue('add',item)} onClearQueue={()=>updateQueue('clear')} onRemoveQueue={item=>updateQueue('remove',item)} onReloadLibrary={loadLibrary}/></Suspense>{stremioPicker}{codePrompt}{toast&&<div className="toast" role="status">{toast}</div>}</>;
  const heroView = ["home", "movies", "series", "apps"].includes(view);
  return (
    <MediaDetailsContext.Provider value={{onDetails:inspect,onPlay:open}}><div className="app-shell" data-navigation-overlay={heroView && !controllerRoom}>
      {controllerRoom&&<div className="remote-casting-bar" role="status"><Smartphone size={16}/><span>Select a video to play on your paired screen</span><button className="text-button" onClick={()=>navigate('remote')}>Controls</button><button className="text-button" onClick={()=>setControllerRoom('')}>Disconnect</button></div>}
      <Navigation view={settingsTab ? "settings" : view} phone={phone} signedIn={signedIn} searchOpen={searchOpen} profileOpen={profileOpen} profile={activeProfile} onNavigate={next => next === "settings" ? showSettings("root") : navigate(next)}
        recordings={!!recordingsConnection} recordingsActive={view === "catalog" && selectedConnection?.type === "channels"} onRecordings={() => { if (recordingsConnection) browse(recordingsConnection); }}
        overArt={heroView && !controllerRoom}
        onSearch={()=>{setSearchOpen(value=>!value);if(searchOpen){setSearch('');setQuery('');}}}
        onRemote={()=>signedIn?navigate('remote'):signIn()} onProfile={()=>setProfileOpen(true)} onSignIn={signIn}/>
      <main>
        {searchOpen&&<Suspense fallback={<Busy label="Opening search…"/>}><SearchPage value={search} onChange={setSearch} inputRef={searchRef} onClose={()=>{setSearchOpen(false);setSearch('');setQuery('');}} hideYouTubeShorts={hideYouTubeShorts} key={JSON.stringify([auth.activeProfileId, activeProfile])} query={query} connections={connections} library={rawLibrary} actions={tileActions} onChannel={(c,channel)=>{browse(c);setYouTubeChannel(channel);setSearchOpen(false);setSearch('');setQuery('');}}/></Suspense>}
        <div inert={searchOpen || undefined}>
        {view === "home" && (
          <Suspense fallback={<Busy label="Loading your home…" />}>
            <Home hideYouTubeShorts={hideYouTubeShorts} keepPreview={!!activeProfile && !activeProfile.kids && !activeProfile.hideAdult && activeProfile.maxAge == null} cacheIdentity={`${auth.user.id}:${auth.activeProfileId}`} key={auth?.activeProfileId || "preview"} connections={connections} library={rawLibrary} signedIn={signedIn} query={searchOpen ? "" : query} connectionsReady={connectionsReady} connectionsError={connectionsError} canManage={canManageSources} customize={arranging === 'home'} onCustomize={arranged} {...homeActions} />
          </Suspense>
        )}
        {view === "connections" && !canManageSources && <section className="page-section"><div className="page-heading"><div><span className="eyebrow">Shared with you</span><h1>Your connections</h1><p>Your server owner manages these libraries and their settings.</p></div></div><div className="shared-connections">{connections.map(c=><button className="button ghost" key={c.id} onClick={()=>browse(c)}>{c.type==="youtube"?"YouTube":c.name}<ArrowRight size={17}/></button>)}</div>{!connections.some(c=>!c.builtIn)&&<Empty title="No libraries shared yet">Your server owner can give your account access in Settings › Household accounts.</Empty>}</section>}
        {view === "connections" && canManageSources && (
          <Suspense fallback={<Busy />}><Connections
            connections={connections}
            onRefresh={refreshManagedConnections}
            onBrowse={browse}
            initialType={initialConnection}
            onInitialUsed={() => setInitialConnection(undefined)}
            preview={!signedIn}
            onSignIn={signIn}
          /></Suspense>
        )}
        {view === "live" && (
          <Suspense fallback={<Busy label="Loading live TV…"/>}>
            <LiveTV key={auth.activeProfileId} connections={connections} library={rawLibrary} query={searchOpen ? "" : query} canManage={canManageSources} edit={arranging === 'live'} onEdit={arranged} onOpen={open} onFavorite={favorite} onStar={star} onConnect={()=>navigate("connections")}
              onPreview={previewLive} previewKey={playerDock && player ? itemKey(player) : undefined} onExpand={()=>setPlayerExpanded(true)} onStopPreview={stopPreview} reminders={reminders} onRemind={remind}/>
          </Suspense>
        )}
        {dvrScreen && selectedConnection && (
          <Suspense fallback={<Busy label="Loading Channels DVR…"/>}>
            <ChannelsDVR key={`${auth.activeProfileId}:${selectedConnection.id}:${browseParent?.id||""}`} connection={selectedConnection} library={rawLibrary} query={searchOpen ? "" : query} initialTab={browseParent?.id === "channels:live" ? "now" : browseParent ? "recordings" : undefined} onOpen={open}/>
          </Suspense>
        )}
        {(view === "movies" || view === "series") && (
          <Suspense fallback={<Busy label="Loading your libraries…"/>}>
            <Movies key={`${auth.activeProfileId}:${view}`} mode={view} connections={connections} library={rawLibrary} hideYouTubeShorts={hideYouTubeShorts} actions={tileActions} onConnect={()=>navigate("connections")}
              onBrowse={(c, parent, nextKind, category) => { browse(c); if (parent) open(parent); else if (nextKind) setKind(nextKind); if(category)setBrowseCategory(category); }} />
          </Suspense>
        )}
        {view === "catalog" && !dvrScreen && (
          <Suspense fallback={<Busy label="Loading your libraries…"/>}>
            <LibraryBrowser hideYouTubeShorts={hideYouTubeShorts} key={`${auth.activeProfileId}:${view}:${selectedConnection?.id||"all"}`} mode="catalog" selectedConnection={selectedConnection} initialParent={browseParent} initialKind={kind} initialCategory={browseCategory} connections={connections} library={rawLibrary} query={searchOpen ? "" : query} onOpen={open} onFavorite={favorite} onStar={star} onConnect={()=>navigate("connections")} onYouTube={()=>navigate("apps")} onGuide={guide}/>
          </Suspense>
        )}
        {(view === "list" || view === "history") && (
          <Suspense fallback={<Busy label="Loading your list…" />}>
            <MyList key={`${auth.activeProfileId}:${view}`} view={view} library={library} connections={connections} signedIn={signedIn} actions={tileActions}
              onNavigate={navigate} onReload={()=>void loadLibrary().catch(e=>showToast(errorMessage(e)))} onSignIn={signIn} />
          </Suspense>
        )}
        {view === "apps" && (
          <Suspense fallback={<Busy label="Loading YouTube…" />}>
            <YouTubeHub hideYouTubeShorts={hideYouTubeShorts} connections={connections} library={rawLibrary} onOpen={open} onFavorite={favorite}
              onConnect={() => connect(connections.some(c => c.type === "youtube") ? undefined : "youtube")} initialConnectionId={selectedConnection?.type === "youtube" ? selectedConnection.id : undefined} initialChannel={youtubeChannel} onStar={star} onClearQueue={()=>void updateQueue("clear").catch(e=>showToast(errorMessage(e)))} onRemoveQueue={item=>void updateQueue("remove",item).catch(e=>showToast(errorMessage(e)))} />
          </Suspense>
        )}
        </div>
      </main>
      <footer className="app-footer">
        <div>
          <Brand />
          <span>Your screen. Your stories.</span>
        </div>
        <nav aria-label="Additional navigation">
          <button onClick={() => showSettings("sources")}>
            <Cable size={16} />
            Connections
          </button>
          <button onClick={() => navigate("history")}>
            <Clock size={16} />
            History
          </button>
          <button onClick={() => showSettings("root")}>
            <Settings size={16} />
            Settings
          </button>
        </nav>
        <span className="footer-note">
          Personal cinema
        </span>
      </footer>
      {due && !toast && (
        <div className="toast reminder-toast" role="alert">
          <Bell size={18} />
          <span><b>{due.programme.title}</b> starts now on {due.channel.title}.</span>
          <button className="tp-btn small" onClick={() => { dismissReminder(due.key); open(due.channel); }}>Watch</button>
          <button className="icon-button" aria-label="Dismiss reminder" onClick={() => dismissReminder(due.key)}><X size={17} /></button>
        </div>
      )}
      {toast && (
        <div className="toast" role="status">
          <Info size={18} />
          {toast}
          <button
            className="icon-button"
            aria-label="Dismiss notification"
            onClick={() => setToast("")}
          >
            <X size={17} />
          </button>
        </div>
      )}
      <LinkedNotice hidden={!!player || !!due || !!toast || needsProfile}/>
      {stremioPicker}
      {settingsTab && <Suspense fallback={null}><SettingsSheet tab={settingsTab} onTab={showSettings} onClose={() => showSettings(null)} auth={auth} connections={connections}
        preferences={preferences} preferencesBusy={preferencesBusy} preferencesReady={preferencesReady} onHideYouTubeShorts={updateYouTubeShorts} onPlexDirectPlay={updatePlexDirectPlay} onReloadPreferences={reloadPreferences}
        onReloadConnections={refreshManagedConnections} onBrowse={c => { showSettings(null); browse(c); }} onRemovedCurrent={reloadAuth}
        onEditProfile={editProfile} onProfiles={mode => { setProfileMode(mode); setProfileOpen(true); }} onArrange={target => { showSettings(null); navigate(target); setArranging(target); }} onHistory={() => { showSettings(null); navigate("history"); }} onPairPhone={pairPhone} onFullscreen={openFullscreen} onRemote={() => { showSettings(null); navigate("remote"); }}
        onSignOut={async () => { await api('/auth/logout', {}); showSettings(null); setPlayer(null); setRoomId(''); setControllerRoom(''); closePlaybackAudio(); await reloadAuth(); setView('home'); }}
        onToast={showToast} initialConnection={initialConnection} onInitialUsed={() => setInitialConnection(undefined)} phone={phone} roomId={roomId} screenPaired={screenPaired} /></Suspense>}
      {details&&<Suspense fallback={<Busy label="Opening title details"/>}><MediaDetails key={detailsKey.current} item={details} connections={connections} onProgress={saveProgress} savedProgress={entry=>{const saved=rawLibrary.progress.find(p=>itemKey(p.item)===itemKey(entry));return saved&&{seconds:saved.seconds,duration:saved.duration};}} onSwitch={next=>{switchedDetails.current=itemKey(next);setDetails(next);}} saved={favorites.has(itemKey(details))} onClose={()=>setDetails(null)} onFavorite={favorite} onPlay={(item,settings)=>{open(item,settings);setDetails(null);}}/></Suspense>}
      {playerView}
      {pairOpen && (
        <Suspense fallback={null}><PairRemote onClose={() => setPairOpen(false)} onReady={setRoomId} /></Suspense>
      )}
      {deleteProfileId&&<Modal title="Remove this profile?" onClose={()=>{if(!profileBusy)setDeleteProfileId(null);}}><p>{auth.profiles.find(p=>p.id===deleteProfileId)?.name}’s viewing history, watchlist, playlist and saved preferences will be removed. This cannot be undone.</p><div className="form-actions"><button className="button danger" disabled={profileBusy} onClick={async()=>{setProfileBusy(true);try{await api(`/profiles/${deleteProfileId}`,{},'DELETE');if(deleteProfileId===auth.activeProfileId){setPlayer(null);setRoomId('');setControllerRoom('');setView('home');}await reloadAuth();setDeleteProfileId(null);showToast('Profile removed.');}catch(e){showToast(errorMessage(e));}finally{setProfileBusy(false);}}}>{profileBusy?'Removing…':'Remove profile'}</button><button className="button ghost" disabled={profileBusy} onClick={()=>setDeleteProfileId(null)}>Cancel</button></div></Modal>}
      {profilePicker}
      {editProfileId && auth?.profiles.some(p => p.id === editProfileId) && <ProfileEditor profile={auth.profiles.find(p => p.id === editProfileId)!} householdCode={householdCode}
        canRemove={auth.profiles.length > 1} parental={editParental} onClose={() => setEditProfileId(null)}
        onRemove={() => { setEditProfileId(null); setProfileOpen(false); setProfileMode('pick'); setDeleteProfileId(editProfileId); }}
        onSaved={async message => { const r = await api<{ householdCode: boolean }>("/profiles"); setHouseholdCode(r.householdCode); await reloadAuth(); if (message !== 'Household code saved.') setEditProfileId(null); showToast(message); }} />}
      {codePrompt}
      {epgItem && (
        <Modal title={`On ${epgItem.title}`} onClose={() => setEpgItem(null)}>
          {epgError ? (
            <p className="form-error">{epgError}</p>
          ) : epg === null ? (
            <Busy label="Loading program guide" />
          ) : epg.length ? (
            epg.map((p, i) => (
              <div className="program" key={i}>
                <span>
                  {new Date(p.start).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}{" "}
                  –{" "}
                  {new Date(p.end).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
                <h3>{p.title}</h3>
                <p>{p.description}</p>
              </div>
            ))
          ) : (
            <p>Your provider has no program information for this channel.</p>
          )}
          <button
            className="button primary"
            onClick={() => {
              open(epgItem);
              setEpgItem(null);
            }}
          >
            <Play size={17} fill="currentColor" />
            Watch channel
          </button>
        </Modal>
      )}
    </div></MediaDetailsContext.Provider>
  );
}
