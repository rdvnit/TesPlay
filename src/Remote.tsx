import { filterLibraryForYouTubeVisibility } from "./youtube-visibility";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CSSProperties } from "react";
import {
  Play,
  Pause,
  Volume1,
  Volume2,
  VolumeX,
  Captions,
  Gauge,
  Tv,
  ListVideo,
  Film,
  X,
  Plus,
  Minus,
  Smartphone,
  Link,
  Copy,
  Check,
  Power,
} from "lucide-react";
import { clampSubtitleDelay, subtitleDelayLabel, SUBTITLE_DELAY_STEP } from "./subtitle-display";
import { api, ApiError, errorMessage } from "./api";
import { Busy, Modal } from "./components";
import { Button, Sheet, Switch } from "./design/ui";
import { beginPlaybackGesture } from "./playback-audio";
import LiveIndicator from "./LiveIndicator";
import QrCode, { isLocalOnlyUrl } from "./QrCode";
import RemoteConnect, { type WithCode } from "./RemoteConnect";
import RemoteVideoSources from "./RemoteVideoSources";
import RemoteNavigation from "./RemoteNavigation";
import type { RemoteTab } from "./RemoteNavigation";
import type { Auth, Connection, Library, MediaItem, Starred } from "./types";
import { itemKey } from "./types";
import type { RemoteState } from "./remote-state";
import "./phone.css";
import "./remote.css";
const RemoteLibrary = lazy(() => import("./RemoteLibrary"));
const RemoteEpisodes = lazy(() => import("./RemoteEpisodes"));
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const clock = (seconds: number) => {
  const n = Math.floor(Math.max(0, seconds));
  return n >= 3600
    ? `${Math.floor(n / 3600)}:${String(Math.floor(n / 60) % 60).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`
    : `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`;
};
const fill = (value: number, min: number, max: number) =>
  ({ "--fill": `${max > min ? ((Math.min(max, Math.max(min, value)) - min) / (max - min)) * 100 : 0}%` }) as CSSProperties;
const SkipIcon = ({ back }: { back?: boolean }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <g transform={back ? undefined : "matrix(-1 0 0 1 24 0)"}><path d="M3.5 12a8.5 8.5 0 1 0 2.8-6.3" /><path d="M3.5 3.5v4.5H8" /></g>
    <text x={back ? 12.5 : 11.5} y="15.2" textAnchor="middle" fontSize="7.5" fontWeight="700" fontFamily="-apple-system, BlinkMacSystemFont, Inter, sans-serif" fill="currentColor" stroke="none">10</text>
  </svg>
);
type SheetName = "audio" | "speed" | "episodes" | "queue" | "add";
type PageTab = Exclude<RemoteTab, "remote">;

const HANDLED_OPEN_KEY = "tesplay:remote-open-handled";
const readHandledOpen = () => { try { return sessionStorage.getItem(HANDLED_OPEN_KEY); } catch { return null; } };
const writeHandledOpen = (id: string) => { try { sessionStorage.setItem(HANDLED_OPEN_KEY, id); } catch {} };

export default function Remote({
  room,
  setRoom,
  connections,
  library: rawLibrary,
  hideYouTubeShorts = false,
  onOpen,
  onFavorite,
  onStar,
  onAddQueue,
  onRemoveQueue,
  onClearQueue,
  onReloadLibrary,
  auth,
  onAuth,
  onExit,
  onSessionLost,
  withCode,
}: {
  auth: Auth;
  onAuth: (value: Auth) => void;
  onExit: () => Promise<void>;
  onSessionLost: () => Promise<void>;
  withCode: WithCode;
  room: string;
  setRoom: (value: string) => void;
  connections: Connection[];
  library: Library;
  hideYouTubeShorts?: boolean;
  onOpen: (item: MediaItem) => void;
  onFavorite: (item: MediaItem) => void;
  onStar: (value: Starred) => void;
  onAddQueue: (item: MediaItem) => Promise<unknown>;
  onRemoveQueue: (item: MediaItem) => Promise<unknown>;
  onClearQueue: () => Promise<unknown>;
  onReloadLibrary: () => Promise<unknown>;
}) {
  const library = useMemo(
    () =>
      filterLibraryForYouTubeVisibility(
        rawLibrary,
        hideYouTubeShorts,
        connections,
      ),
    [rawLibrary, hideYouTubeShorts, connections],
  );
  const connected = useCallback(
    (value: Auth, roomId: string) => {
      onAuth(value);
      setRoom(roomId);
    },
    [onAuth, setRoom],
  );
  const [code, setCode] = useState(() => {
    const code = new URLSearchParams(location.search).get("remote") || "";
    return /^\d{6}$/.test(code) ? code : "";
  });
  const [tab, setTab] = useState<RemoteTab>("remote");
  const [visited, setVisited] = useState<Set<PageTab>>(() => new Set());
  useEffect(() => {
    setTab("remote");
    setVisited(new Set());
  }, [room]);
  const [state, setState] = useState<RemoteState | null>(null),
    [screenName, setScreenName] = useState(""),
    [online, setOnline] = useState(false),
    [synced, setSynced] = useState(false);
  const [error, setError] = useState(""),
    [sheet, setSheet] = useState<SheetName | null>(null),
    [busy, setBusy] = useState(false);
  const [scrub, setScrub] = useState<number | null>(null),
    [volume, setVolume] = useState<number | null>(null);
  const scrubRef = useRef<number | null>(null),
    volumeRef = useRef<number | null>(null);
  const reportedVolume = state?.volume;
  useEffect(() => {
    if (
      volume !== null &&
      volumeRef.current === null &&
      reportedVolume !== undefined &&
      Math.abs(reportedVolume - volume) < 0.005
    )
      setVolume(null);
  }, [reportedVolume, volume]);
  useEffect(() => {
    setState(null);
    setOnline(false);
    setSynced(false);
    setError("");
    setScreenName("");
    if (!room) return;
    const controller = new AbortController();
    let pending = false;
    const sync = async () => {
      if (pending) return;
      pending = true;
      try {
        const value = await api<{ state: RemoteState | null; online: boolean; screenName?: string | null; open?: { id: string; path: string } | null }>(
          `/remote/state?roomId=${encodeURIComponent(room)}`,
          undefined,
          undefined,
          controller.signal,
        );
        if (!controller.signal.aborted && value.open?.path?.startsWith("/") && !value.open.path.startsWith("//") && readHandledOpen() !== value.open.id) {
          writeHandledOpen(value.open.id);
          window.location.assign(value.open.path);
          return;
        }
        if (!controller.signal.aborted) {
          setState(value.state);
          setOnline(value.online);
          setScreenName(value.screenName || "");
          setSynced(true);
        }
      } catch (reason) {
        if (!controller.signal.aborted) {
          setOnline(false);
          setSynced(true);
          setError(errorMessage(reason));
          if (reason instanceof ApiError && reason.status === 401)
            void onSessionLost();
        }
      } finally {
        pending = false;
      }
    };
    void sync();
    const timer = window.setInterval(sync, 1250);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [room, onSessionLost]);
  useEffect(() => {
    scrubRef.current = null;
    volumeRef.current = null;
    setScrub(null);
    setVolume(null);
  }, [state?.item?.id, state?.item?.connectionId, room]);
  async function send(command: string, value?: number) {
    setError("");
    setBusy(true);
    try {
      await api("/remote/command", { roomId: room, command, value });
    } catch (reason) {
      setError(errorMessage(reason));
      if (command === "volume")
        setVolume((current) => (current === value ? null : current));
    } finally {
      setBusy(false);
    }
  }
  async function queueAction(action: () => Promise<unknown>, changed = false) {
    try {
      await action();
      setError("");
      if (changed && online)
        await api("/remote/command", {
          roomId: room,
          command: "queue-changed",
        });
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }
  const select = (next: RemoteTab) => {
    setTab(next);
    setSheet(null);
    if (next !== "remote") setVisited((value) => value.has(next) ? value : new Set(value).add(next));
  };
  const open = (item: MediaItem) => {
    onOpen(item);
    setSheet(null);
    setTab("remote");
  };
  const exit = () => void onExit().catch((e) => setError(errorMessage(e)));
  const active = !!state?.item && online;
  const playing = state?.phase === "playing";
  const isLive = state?.isLive ?? false;
  const working = ["loading", "seeking", "stalled"].includes(
    state?.phase || "",
  );
  const start = state?.seekableStartSeconds ?? 0,
    end = state?.seekableEndSeconds ?? state?.durationSeconds ?? 0;
  const position = state?.positionSeconds ?? 0;
  const commitSeek = () => {
    const value = scrubRef.current;
    if (value === null || isLive) return;
    scrubRef.current = null;
    setScrub(null);
    void send("seek-to", value);
  };
  const commitVolume = () => {
    const value = volumeRef.current;
    if (value === null) return;
    volumeRef.current = null;
    setVolume(value);
    void send("volume", value);
  };
  const item = state?.item;
  const artwork = item?.backdrop || item?.poster;
  const queue = library.queue || [];
  const screen = screenName || "your screen";
  const shownPosition = scrub ?? position;
  const duration = state?.durationSeconds ?? end;
  const shownVolume = volume ?? state?.volume ?? 1;
  const remoteOnly = auth.scope === "remote";
  const status = !synced ? "Connecting…" : online ? `Connected to ${screen}` : `${screenName || "Your screen"} is offline`;
  const playable = (value: MediaItem) => !["folder", "series"].includes(value.type);
  return (
    <div className="tp phone-remote" data-tab={tab}>
      {!room ? (
        <div className="ph-body rm-pair">
          <div className="rm-pair-icon"><Smartphone aria-hidden="true" /></div>
          <h1 className="ph-h1">Your Phone Is the Remote</h1>
          <RemoteConnect onConnected={connected} withCode={withCode} />
          <form
            className="ph-form"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setError("");
              try {
                await withCode(async householdCode => {
                  const value = await api<Auth & { roomId: string }>("/remote/join", { code, householdCode });
                  connected(value, value.roomId);
                });
              } catch (reason) {
                setError(errorMessage(reason));
              } finally {
                setBusy(false);
              }
            }}
          >
            <div className="tp-list ph-list">
              <div className="tp-li cf-row">
                <label htmlFor="rm-pair-code">Or type the pairing code from a screen</label>
                <input
                  id="rm-pair-code"
                  className="cf-in mono"
                  required
                  autoComplete="off"
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  placeholder="000000"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                />
              </div>
            </div>
            <p className="ph-foot">Use the same account as your screen.</p>
            <button className="tp-btn primary ph-wide rm-gap" disabled={busy}>
              {busy ? "Connecting…" : "Connect Remote"}
            </button>
          </form>
          <button className="tp-btn glass ph-wide rm-gap" type="button" onClick={exit}>
            {remoteOnly ? "Sign out remote" : "Use this phone as a browser"}
          </button>
        </div>
      ) : (
        <>
          <main key={room} className="rm-main">
            {tab === "remote" && (
              <section aria-label="Playback controls">
                <header className="rm-head">
                  <span className="rm-dot" data-online={online} aria-hidden="true" />
                  <span className="rm-name" role="status" aria-live="polite">{status}</span>
                  <button
                    className="tp-btn glass tp-round rm-small"
                    type="button"
                    aria-label={remoteOnly ? "Sign out remote" : `Disconnect from ${screen}`}
                    title={remoteOnly ? "Sign out remote" : "Disconnect"}
                    onClick={exit}
                  >
                    <Power aria-hidden="true" />
                  </button>
                </header>
                <div className="rm-art">
                  {artwork && (
                    <img
                      key={artwork}
                      src={artwork}
                      alt=""
                      onError={(e) => {
                        e.currentTarget.style.display = "none";
                      }}
                    />
                  )}
                  {item ? (
                    <>
                      <div className="shade" />
                      <div className="art" aria-hidden="true">{item.title}</div>
                    </>
                  ) : (
                    <Film className="rm-art-empty" aria-hidden="true" />
                  )}
                </div>
                <div className="rm-title">
                  <b>{item?.title || "What are we watching?"}</b>
                  <span>
                    {item
                      ? [
                          item.year,
                          item.type === "audio"
                            ? "Audio"
                            : item.type === "live"
                              ? "Live TV"
                              : item.type === "episode"
                                ? "Episode"
                                : item.type === "movie"
                                  ? "Movie"
                                  : "Video",
                          item.source,
                          state?.phase === "stalled"
                            ? "Reconnecting…"
                            : working
                              ? "Getting ready…"
                              : state?.phase === "error"
                                ? "Playback error"
                                : playing
                                  ? "Playing"
                                  : state?.phase === "ended"
                                    ? "Finished"
                                    : "Paused",
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : "Pick something in Library or Search."}
                  </span>
                </div>
                <div className="rm-progress">
                  {isLive ? (
                    <LiveIndicator playing={playing && online} />
                  ) : (
                    <>
                      <input
                        className="rm-range"
                        aria-label="Playback position"
                        aria-valuetext={`${clock(shownPosition)} of ${clock(duration)}`}
                        type="range"
                        min={start}
                        max={Math.max(start, end)}
                        step="1"
                        value={Math.min(end, Math.max(start, shownPosition))}
                        style={fill(shownPosition, start, end)}
                        disabled={!active || end <= start || working}
                        onChange={(e) => {
                          scrubRef.current = Number(e.target.value);
                          setScrub(scrubRef.current);
                        }}
                        onPointerUp={commitSeek}
                        onPointerCancel={() => { scrubRef.current = null; setScrub(null); }}
                        onKeyUp={commitSeek}
                        onBlur={commitSeek}
                      />
                      <div className="rm-times" aria-hidden="true">
                        <span>{clock(shownPosition)}</span>
                        <span>{duration > shownPosition ? `-${clock(duration - shownPosition)}` : clock(duration)}</span>
                      </div>
                    </>
                  )}
                </div>
                <div className="rm-transport">
                  {!isLive && (
                    <button
                      className="rm-skip"
                      type="button"
                      aria-label="Back 10 seconds"
                      disabled={!active || end <= start || working}
                      onClick={() => void send("seek", -10)}
                    >
                      <SkipIcon back />
                    </button>
                  )}
                  <button
                    className="rm-play"
                    type="button"
                    aria-label={playing ? "Pause" : "Play"}
                    disabled={
                      !active ||
                      busy ||
                      working ||
                      state?.needsAudioUnlock ||
                      state?.phase === "error"
                    }
                    onClick={() => void send(playing ? "pause" : "play")}
                  >
                    {working ? (
                      <Busy label="Preparing playback" />
                    ) : playing ? (
                      <Pause fill="currentColor" aria-hidden="true" />
                    ) : (
                      <Play fill="currentColor" aria-hidden="true" />
                    )}
                  </button>
                  {!isLive && (
                    <button
                      className="rm-skip"
                      type="button"
                      aria-label="Forward 10 seconds"
                      disabled={!active || end <= start || working}
                      onClick={() => void send("seek", 10)}
                    >
                      <SkipIcon />
                    </button>
                  )}
                </div>
                {state?.needsAudioUnlock && (
                  <p className="rm-help" role="status">
                    Tap Enable playback on the car's screen once to allow sound.
                  </p>
                )}
                {!online && synced && (
                  <p className="rm-help">
                    Keep TesPlay open on the car's screen. The remote reconnects on its own.
                  </p>
                )}
                <div className="rm-vol">
                  <button
                    className="rm-mute"
                    type="button"
                    aria-label={state?.muted ? "Unmute" : "Mute"}
                    aria-pressed={state?.muted ?? false}
                    disabled={!active}
                    onClick={() => void send("mute", state?.muted ? 0 : 1)}
                  >
                    {state?.muted ? <VolumeX aria-hidden="true" /> : <Volume1 aria-hidden="true" />}
                  </button>
                  <input
                    className="rm-range"
                    aria-label="Car volume"
                    aria-valuetext={state?.muted ? "Muted" : `${Math.round(shownVolume * 100)}%`}
                    type="range"
                    min="0"
                    max="1"
                    step="0.01"
                    disabled={!active}
                    value={shownVolume}
                    style={fill(state?.muted ? 0 : shownVolume, 0, 1)}
                    onChange={(e) => {
                      volumeRef.current = Number(e.target.value);
                      setVolume(volumeRef.current);
                    }}
                    onPointerUp={commitVolume}
                    onPointerCancel={commitVolume}
                    onKeyUp={commitVolume}
                    onBlur={commitVolume}
                  />
                  <Volume2 aria-hidden="true" />
                </div>
                <div className="rm-pills">
                  <button className="tp-btn glass" type="button" aria-haspopup="dialog" onClick={() => setSheet("audio")}>
                    <Captions aria-hidden="true" />Audio &amp; subtitles
                  </button>
                  <button className="tp-btn glass" type="button" aria-haspopup="dialog" disabled={!active || isLive} onClick={() => setSheet("speed")}>
                    <Gauge aria-hidden="true" />Speed {state?.playbackRate ?? 1}×
                  </button>
                  <button className="tp-btn glass" type="button" aria-haspopup="dialog" disabled={item?.type !== "episode" || !item.connectionId} onClick={() => setSheet("episodes")}>
                    <Tv aria-hidden="true" />Episodes
                  </button>
                  <button className="tp-btn glass" type="button" aria-haspopup="dialog" onClick={() => { setSheet("queue"); void queueAction(onReloadLibrary); }}>
                    <ListVideo aria-hidden="true" />Queue{queue.length ? ` · ${queue.length}` : ""}
                  </button>
                </div>
              </section>
            )}
            {(["library", "search"] as const).map((page) => visited.has(page) && (
              <div key={page} className="rm-page" hidden={tab !== page}>
                <Suspense fallback={<Busy label="Loading your library…" />}>
                  <RemoteLibrary
                    mode={page}
                    connections={connections}
                    library={rawLibrary}
                    hideYouTubeShorts={hideYouTubeShorts}
                    onOpen={open}
                    onFavorite={onFavorite}
                    onStar={onStar}
                    onClearQueue={() => void queueAction(onClearQueue, true)}
                    onRemoveQueue={(value) =>
                      void queueAction(() => onRemoveQueue(value), true)
                    }
                  />
                </Suspense>
              </div>
            ))}
            <div className="rm-page" hidden={tab !== "video"}>
              <h1 className="ph-h1">Your Video</h1>
              <p className="ph-lead">Play a video from this phone or a link on the car's screen.</p>
              <RemoteVideoSources
                key={room}
                roomId={room}
                online={online}
                onPlayed={() => select("remote")}
              />
            </div>
          </main>
          <RemoteNavigation current={tab} onSelect={select} />
        </>
      )}
      {sheet === "audio" && (
        <Sheet title="Audio & Subtitles" onClose={() => setSheet(null)}>
          <div className="tp-list">
            <div className="tp-li">
              <div className="grow"><b>Subtitles</b>{!state?.subtitlesAvailable && <span>None for this video</span>}</div>
              <Switch label="Subtitles" checked={state?.subtitlesEnabled ?? false} disabled={!active || !state?.subtitlesAvailable} onChange={() => void send("captions")} />
            </div>
            {state?.subtitlesEnabled && (
              <div className="tp-li">
                <div className="grow"><b>Subtitle timing</b><span aria-live="polite">{subtitleDelayLabel(state.subtitleDelaySeconds ?? 0)}</span></div>
                <Button small aria-label="Show subtitles earlier" disabled={!active} onClick={() => void send("subtitle-delay", clampSubtitleDelay((state.subtitleDelaySeconds ?? 0) - SUBTITLE_DELAY_STEP))}><Minus aria-hidden="true" /></Button>
                <Button small aria-label="Show subtitles later" disabled={!active} onClick={() => void send("subtitle-delay", clampSubtitleDelay((state.subtitleDelaySeconds ?? 0) + SUBTITLE_DELAY_STEP))}><Plus aria-hidden="true" /></Button>
              </div>
            )}
            <div className="tp-li">
              <div className="grow"><b>Sound</b></div>
              <Switch label="Sound" checked={!state?.muted} disabled={!active} onChange={() => void send("mute", state?.muted ? 0 : 1)} />
            </div>
            {!state?.fullscreenLocked && (
              <div className="tp-li">
                <div className="grow"><b>Full screen on the car</b></div>
                <Switch label="Full screen on the car" checked={state?.fullscreen ?? false} disabled={!active} onChange={() => void send("fullscreen")} />
              </div>
            )}
          </div>
        </Sheet>
      )}
      {sheet === "speed" && (
        <Sheet title="Speed" onClose={() => setSheet(null)}>
          <div className="tp-list" role="radiogroup" aria-label="Playback speed">
            {SPEEDS.map((value) => {
              const on = (state?.playbackRate ?? 1) === value;
              return (
                <button key={value} type="button" className="tp-li" role="radio" aria-checked={on} disabled={!active || isLive}
                  onClick={() => { void send("rate", value); setSheet(null); }}>
                  <div className="grow"><b>{value === 1 ? "Normal" : `${value}×`}</b></div>
                  {on && <Check className="tp-check" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </Sheet>
      )}
      {sheet === "episodes" && item?.type === "episode" && (
        <Sheet title="Episodes" onClose={() => setSheet(null)} className="rm-episodes">
          <Suspense fallback={<Busy label="Loading episode picker" />}>
            <RemoteEpisodes item={item} onSelect={open} disabled={!active || busy} />
          </Suspense>
        </Sheet>
      )}
      {sheet === "queue" && (
        <Sheet title={`Up Next${queue.length ? ` · ${queue.length}` : ""}`} onClose={() => setSheet(null)}
          trailing={queue.length > 0 ? <button className="tp-btn small glass" type="button" onClick={() => void queueAction(onClearQueue, true)}>Clear</button> : undefined}>
          {queue.length ? (
            <div className="tp-list">
              {queue.map((value, index) => (
                <div className="tp-li rm-queue-row" key={itemKey(value)}>
                  <button type="button" className="rm-queue-open" disabled={!online} onClick={() => open(value)}>
                    <span className="rm-queue-n" aria-hidden="true">{index + 1}</span>
                    {value.poster ? <img src={value.poster} alt="" /> : <Film aria-hidden="true" />}
                    <span className="grow"><b>{value.title}</b><span>{value.source}</span></span>
                  </button>
                  <button type="button" className="tp-sheet-x" aria-label={`Remove ${value.title} from queue`}
                    onClick={() => void queueAction(() => onRemoveQueue(value), true)}>
                    <X aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p>Nothing queued yet. Add titles from My List, or browse the library.</p>
          )}
          <button className="tp-btn glass ph-wide" type="button" onClick={() => setSheet("add")}>
            <Plus aria-hidden="true" />Add from My List
          </button>
        </Sheet>
      )}
      {sheet === "add" && (
        <Sheet title="Add to Queue" onClose={() => setSheet("queue")}>
          {library.favorites.some(playable) ? (
            <div className="tp-list">
              {library.favorites.filter(playable).map((value) => {
                const added = queue.some((queued) => itemKey(queued) === itemKey(value));
                return (
                  <button key={itemKey(value)} type="button" className="tp-li" disabled={added}
                    onClick={() => void queueAction(() => onAddQueue(value), true)}>
                    <span className="grow"><b>{value.title}</b><span>{value.source}</span></span>
                    {added ? <Check className="tp-check" aria-label="In queue" /> : <Plus className="tp-chev" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          ) : (
            <p>Save titles to My List while browsing, then add them here.</p>
          )}
        </Sheet>
      )}
      {error && (
        <p className="rm-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function PairRemote({
  onClose,
  onReady,
}: {
  onClose: () => void;
  onReady: (roomId: string) => void;
}) {
  const [pair, setPair] = useState<{
      token: string;
      code: string;
      roomId: string;
      expiresAt: string;
    } | null>(null),
    [error, setError] = useState(""),
    [copied, setCopied] = useState(false);
  useEffect(() => {
    let dead = false;
    api<{ code: string; token: string; roomId: string; expiresAt: string }>(
      "/remote/pair",
      {},
    )
      .then((r) => {
        if (dead) return;
        setPair(r);
        onReady(r.roomId);
      })
      .catch((e) => setError(errorMessage(e)));
    return () => {
      dead = true;
    };
  }, [onReady]);
  const [publicUrl, setPublicUrl] = useState(location.origin);
  useEffect(() => {
    let dead = false;
    api<{ publicUrl?: string }>("/settings")
      .then((settings) => {
        if (!dead && settings.publicUrl)
          setPublicUrl(settings.publicUrl.replace(/\/$/, ""));
      })
      .catch(() => {});
    return () => {
      dead = true;
    };
  }, []);
  const link = `${publicUrl}/?remote=${encodeURIComponent(pair?.code || "1")}#token=${encodeURIComponent(pair?.token || "")}`;
  return (
    <Modal title="Your phone. Your remote." onClose={onClose}>
      <div className="pair-illustration">
        <Smartphone size={44} />
        <Link size={23} />
        <Play size={36} />
      </div>
      <p>
        Scan with any phone to connect its remote immediately. No TesPlay login
        is needed.
      </p>
      <button
        className="button primary full"
        onClick={() => beginPlaybackGesture()}
      >
        Enable playback on this screen
      </button>
      <p className="form-help">
        Tap once so your phone can start videos with sound.
      </p>
      {pair && (
        <QrCode value={link} label="Scan to connect your phone remote" />
      )}
      <div className="pair-code">{pair?.code || "··· ···"}</div>
      {isLocalOnlyUrl(link) && (
        <div className="qr-local-notice">
          Your phone needs a reachable TesPlay address. This computer-only
          preview cannot be opened on another device.
        </div>
      )}
      <p className="form-help">
        {pair
          ? `Pair before ${new Date(pair.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. You can close this panel after entering the code. This browser stays authorized until you remove it in Settings or its authorization expires.`
          : "Creating a secure pairing code…"}
      </p>
      <button
        className="button ghost full"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(link);
            setCopied(true);
          } catch {
            setError(`Open ${link} on your phone.`);
          }
        }}
      >
        {copied ? <Check size={18} /> : <Copy size={18} />}{" "}
        {copied ? "Link copied" : "Copy remote link"}
      </button>
      {error && <div className="form-error">{error}</div>}
    </Modal>
  );
}

