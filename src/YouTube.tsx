import './youtube.css';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { ChevronLeft, Info, ListPlus, Play, Search, Star, Users } from 'lucide-react';
import { api, ApiError, errorMessage, youtubeId } from './api';
import { Busy, MediaDetailsContext, RefreshButton } from './components';
import { Button, RoundButton } from './design/ui';
import YouTubeHome from './YouTubeHome';
import { LibraryTile } from './LibraryTile';
import type { TileActions } from './LibraryTile';
import type { Connection, Library, MediaItem, Starred } from './types';
import { recall, screenKey, screenWriter } from './screen-cache';
import { itemKey } from './types';
import { clock } from './library-rows';
import { filterLibraryForYouTubeVisibility, filterYouTubeItems, filterYouTubeShelves } from './youtube-visibility';

type Pane = 'home' | 'subscriptions' | 'playlists' | 'history' | 'search';
type Collection = { id: string; title: string; thumbnail?: string; videoCount?: number };
type ChannelRow = { id: string; title: string; items: MediaItem[] };
type Result = { items?: MediaItem[]; channels?: Collection[]; playlists?: Collection[]; channelRows?: ChannelRow[]; starredChannels?: { id: string; thumbnail?: string }[]; nextPageToken?: string | null; nextOffset?: number | null; partial?: boolean; total?: number; totalChannels?: number };
type Latest = { items: MediaItem[]; channelAvatars?: Record<string, string> };
const panes: { id: Pane; label: string }[] = [{ id: 'home', label: 'Home' }, { id: 'subscriptions', label: 'Subscriptions' }, { id: 'playlists', label: 'Playlists' }, { id: 'history', label: 'Watched' }];
const personalPanes: Pane[] = ['subscriptions', 'playlists'];
const tints = [['#f6d3c4', '#5a2312'], ['#cfe3f7', '#173a5c'], ['#d6efd8', '#1e4a24'], ['#e6daf6', '#3d2266'], ['#f6e6bd', '#5a4410'], ['#cdeeee', '#164b4b'], ['#f5d0de', '#5c1a33'], ['#dcdfe6', '#2b313d']];
const tint = (text: string) => tints[[...text].reduce((sum, c) => sum + c.charCodeAt(0), 0) % tints.length];
const initials = (text: string) => text.split(/\s+/).filter(Boolean).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase();
function Avatar({ title, src, size }: { title: string; src?: string; size: 's' | 'l' }) {
  const [bg, fg] = tint(title);
  return <span className={`yt-av ${size}`} style={{ background: bg, color: fg }} aria-hidden="true">{src ? <img src={src} alt="" loading="lazy" /> : initials(title)}</span>;
}
const ago = (iso?: string) => {
  const time = Date.parse(iso || ''); if (!time) return '';
  const hours = (Date.now() - time) / 3600e3;
  return hours < 1 ? 'Just now' : hours < 24 ? `${Math.floor(hours)} h ago` : hours < 48 ? 'Yesterday' : hours < 24 * 7 ? `${Math.floor(hours / 24)} days ago` : new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};
function Row({ id, title, link, grid = 'c6', children }: { id: string; title: string; link?: ReactNode; grid?: string; children: ReactNode }) {
  return <section className="tp-row" aria-labelledby={id}><div className="tp-rowhead"><h2 id={id}>{title}</h2>{link}</div><div className={grid === 'rail' ? 'tp-rail c5' : `tp-grid ${grid}`}>{children}</div></section>;
}
const RowLink = ({ label, onClick }: { label: string; onClick: () => void }) => <button type="button" className="link" onClick={onClick}>{label}</button>;

export default function YouTubeHub({ connections, library: rawLibrary, hideYouTubeShorts = false, onOpen, onFavorite, onConnect, onStar, onClearQueue, onRemoveQueue, initialConnectionId, initialChannel }: {
  connections: Connection[]; library: Library; hideYouTubeShorts?: boolean; onOpen: (item: MediaItem) => void; onFavorite: (item: MediaItem) => void; onConnect: () => void; onStar: (value: Starred) => void; onClearQueue: () => void; onRemoveQueue: (item: MediaItem) => void; initialConnectionId?: string; initialChannel?: Collection;
}) {
  const details = useContext(MediaDetailsContext);
  const library = useMemo(() => filterLibraryForYouTubeVisibility(rawLibrary, hideYouTubeShorts, connections), [rawLibrary, hideYouTubeShorts, connections]);
  const accounts = connections.filter(c => c.type === 'youtube');
  const [accountId, setAccountId] = useState(initialConnectionId || accounts[0]?.id || '');
  const c = accounts.find(a => a.id === accountId) || accounts[0];
  const shared = !!c?.shared;
  const [chosenPane, setPane] = useState<Pane>(initialChannel ? 'subscriptions' : 'home');
  const [selection, setSelection] = useState<(Collection & { kind: 'channel' | 'playlist' }) | null>(initialChannel ? { ...initialChannel, kind: 'channel' } : null);
  const pane = shared && !selection && personalPanes.includes(chosenPane) ? 'home' : chosenPane;
  const [draft, setDraft] = useState(''), [query, setQuery] = useState(''), [cursor, setCursor] = useState<{ token?: string; offset?: number } | null>(null), [next, setNext] = useState<typeof cursor>(null);
  const [items, setItems] = useState<MediaItem[]>([]), [collections, setCollections] = useState<Collection[]>([]), [channelRows, setChannelRows] = useState<ChannelRow[]>([]);
  const [starAvatars, setStarAvatars] = useState<Map<string, string>>(() => new Map());
  const [latestAvatars, setLatestAvatars] = useState<Record<string, string>>({});
  const [latest, setLatest] = useState<MediaItem[]>([]), [homePlaylists, setHomePlaylists] = useState<Collection[]>([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [partial, setPartial] = useState(false), [total, setTotal] = useState<number | null>(null), [refresh, setRefresh] = useState(0);
  const [reconnect, setReconnect] = useState(false);
  const lastRefresh = useRef(refresh), lastHomeRefresh = useRef(refresh);
  const personal = !shared && c?.authMode === 'oauth' && c.oauthAuthorized;
  const needsGoogle = !selection && ['home', 'subscriptions', 'playlists'].includes(pane) && !personal && !shared;
  const rawHistory = rawLibrary.progress.filter(p => accounts.some(a => a.id === p.item.connectionId));
  const history = library.progress.filter(p => accounts.some(a => a.id === p.item.connectionId));
  const queue = library.queue || [], queued = new Set(queue.map(itemKey));
  const starred = (id: string) => library.stars?.some(s => s.connectionId === c?.id && s.kind === 'channel' && s.id === id) || false;
  const stars = (library.stars || []).filter(s => s.connectionId === c?.id && s.kind === 'channel');
  const starredKey = stars.map(s => s.id).join(',');
  const progress = new Map(history.map(p => [itemKey(p.item), p.duration ? p.seconds / p.duration * 100 : 0]));
  const actions: TileActions = { onOpen, onFavorite, saved: item => queued.has(itemKey(item)) };
  useEffect(() => { if (initialChannel) { setPane('subscriptions'); setSelection({ ...initialChannel, kind: 'channel' }); setCursor(null); } }, [initialChannel]);
  useEffect(() => {
    const controller = new AbortController(), cache = screenWriter(), force = refresh !== lastRefresh.current; lastRefresh.current = refresh;
    if (!cursor) { setItems([]); setCollections([]); setChannelRows([]); setTotal(null); } setError(''); setReconnect(false); setPartial(false); setNext(null);
    if (!c || pane === 'history' && !selection || pane === 'home' && shared && !selection || needsGoogle || (pane === 'search' && !query && !selection)) { setBusy(false); return () => controller.abort(); }
    const params = new URLSearchParams(); if (cursor?.token) params.set('pageToken', cursor.token); if (cursor?.offset !== undefined) params.set('offset', String(cursor.offset)); if (pane === 'search') params.set('q', query);
    const path = selection ? `${selection.kind}/${encodeURIComponent(selection.id)}/videos` : { home: 'feed', subscriptions: 'subscriptions', playlists: 'playlists', search: 'search', history: '' }[pane];
    const key = screenKey(`${path}?${params}`, c, pane === 'home' ? starredKey : ''), known = cursor || force ? undefined : recall<Result>(key);
    const show = (r: Result) => {
      setItems(previous => [...new Map([...(cursor ? previous : []), ...(r.items || [])].map(i => [i.id, i])).values()]);
      setCollections(previous => [...new Map([...(cursor ? previous : []), ...(r.channels || r.playlists || [])].map(i => [i.id, i])).values()]);
      if (r.starredChannels) setStarAvatars(new Map(r.starredChannels.flatMap(x => x.thumbnail ? [[x.id, x.thumbnail] as const] : [])));
      setChannelRows(previous => [...new Map([...(cursor ? previous : []), ...(r.channelRows || [])].map(row => [row.id, row])).values()]);
      setNext(r.nextPageToken ? { token: r.nextPageToken } : r.nextOffset != null ? { offset: r.nextOffset } : null); setTotal(r.total ?? r.totalChannels ?? null); setPartial(!!r.partial);
    };
    setBusy(!known);
    if (known) show(known);
    void api<Result>(`/youtube/${c.id}/${path}?${params}`, undefined, undefined, controller.signal).then(r => {
      if (controller.signal.aborted) return;
      const kept = cursor ? r : cache.keep(key, r);
      if (kept !== known) show(kept);
    }).catch(e => { if (!controller.signal.aborted) { if (cache.refused(key, e)) show({}); setError(errorMessage(e)); setReconnect(e instanceof ApiError && e.status === 409 && c.authMode === 'oauth'); } }).finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [c?.id, c?.authMode, c?.oauthAuthorized, pane, selection?.id, selection?.kind, query, cursor, refresh, needsGoogle, shared, starredKey]);
  useEffect(() => {
    if (!c || !personal || pane !== 'home' || selection) return;
    const controller = new AbortController(), cache = screenWriter(), force = refresh !== lastHomeRefresh.current; lastHomeRefresh.current = refresh;
    const latestKey = screenKey('latest', c), playlistsKey = screenKey('playlists?', c);
    const showLatest = (r: Latest) => { setLatest(r.items); setLatestAvatars(r.channelAvatars || {}); }, showPlaylists = (r: Result) => setHomePlaylists(r.playlists || []);
    const knownLatest = force ? undefined : recall<Latest>(latestKey), knownPlaylists = force ? undefined : recall<Result>(playlistsKey);
    if (knownLatest) showLatest(knownLatest);
    if (knownPlaylists) showPlaylists(knownPlaylists);
    void api<Latest>(`/youtube/${encodeURIComponent(c.id)}/latest`, undefined, undefined, controller.signal).then(r => { if (!controller.signal.aborted) { const kept = cache.keep(latestKey, r); if (kept !== knownLatest) showLatest(kept); } }).catch(() => { if (!controller.signal.aborted) setLatest([]); });
    void api<Result>(`/youtube/${encodeURIComponent(c.id)}/playlists`, undefined, undefined, controller.signal).then(r => { if (!controller.signal.aborted) { const kept = cache.keep(playlistsKey, r); if (kept !== knownPlaylists) showPlaylists(kept); } }).catch(() => { if (!controller.signal.aborted) setHomePlaylists([]); });
    return () => controller.abort();
  }, [c?.id, personal, pane, !!selection, refresh]);
  const changePane = (value: Pane) => { setPane(value); setSelection(null); setCursor(null); };
  const choose = (value: Collection, kind: 'channel' | 'playlist' = pane === 'playlists' ? 'playlist' : 'channel') => { setSelection({ ...value, kind }); setCursor(null); window.scrollTo({ top: 0 }); };
  const search = (e: FormEvent) => { e.preventDefault(); const id = youtubeId(draft); if (id && c) { onOpen({ id, title: 'YouTube video', type: 'video', source: 'YouTube', providerType: 'youtube', connectionId: c.id }); return; } if (!draft.trim()) return; setSelection(null); setCursor(null); setQuery(draft.trim()); setPane('search'); };
  const unfiltered = pane === 'history' && !selection ? rawHistory.map(p => p.item) : items;
  const visible = filterYouTubeItems(unfiltered, hideYouTubeShorts, connections, rawLibrary.progress), visibleRows = filterYouTubeShelves(channelRows, hideYouTubeShorts, connections, rawLibrary.progress);
  const newest = !personal ? [] : filterYouTubeItems(latest, hideYouTubeShorts, connections, rawLibrary.progress);
  const ordered = [...collections].sort((a, b) => pane === 'subscriptions' ? Number(starred(b.id)) - Number(starred(a.id)) : 0);
  const video = (item: MediaItem) => <LibraryTile key={itemKey(item)} item={item} actions={actions} src={item.poster} heading={item.title} onClick={() => onOpen(item)} label={`Play ${item.title}`}
    caption={[item.subtitle || item.categoryLabel, ago(item.publishedAt)].filter(Boolean).join(' · ')} progress={progress.get(itemKey(item)) || undefined}
    topRight={item.duration ? <span className="tp-pill-time">{clock(item.duration)}</span> : undefined} />;
  const collection = (value: Collection, kind: 'channel' | 'playlist') => <div className="yt-coll" key={value.id}>
    <button type="button" className={`tp-card${kind === 'channel' ? ' yt-chancard' : ''}`} onClick={() => choose(value, kind)} aria-label={`Open ${value.title}`}>
      {kind === 'playlist' ? <div className="tp-thumb">{value.thumbnail && <img src={value.thumbnail} alt="" loading="lazy" />}</div> : <span className="yt-chan"><Avatar title={value.title} src={value.thumbnail} size="l" /></span>}
      <span className="tp-cardtext"><b>{value.title}</b><span>{pane === 'search' ? 'Channel' : value.videoCount ? `${value.videoCount} videos` : kind === 'playlist' ? 'Playlist' : 'Channel'}</span></span>
    </button>
    {kind === 'channel' && pane === 'subscriptions' && c && <RoundButton className="yt-starbtn" label={`${starred(value.id) ? 'Unstar' : 'Star'} ${value.title}`} aria-pressed={starred(value.id)} onClick={() => onStar({ connectionId: c.id, kind: 'channel', id: value.id, title: value.title })}><Star fill={starred(value.id) ? 'currentColor' : 'none'} aria-hidden="true" /></RoundButton>}
  </div>;
  const watchPlaylist = <Row id="yt-queue" title="Watch Playlist" grid="c6" link={queue.length > 0 ? <><RowLink label="Clear" onClick={onClearQueue} /><RowLink label="Play all" onClick={() => onOpen(queue[0])} /></> : undefined}>
    {queue.map(item => <LibraryTile key={itemKey(item)} item={item} src={item.poster} heading={item.title} onClick={() => onOpen(item)} label={`Play ${item.title}`}
      caption={item.subtitle || item.categoryLabel || 'YouTube'} topRight={item.duration ? <span className="tp-pill-time">{clock(item.duration)}</span> : undefined}
      actions={{ ...actions, onFavorite: onRemoveQueue }} />)}
  </Row>;
  const hero = pane === 'home' && !selection ? newest[0] : undefined;
  const heroSaved = hero && queued.has(itemKey(hero));

  return <div className="tp yt-page">
    {hero && <section className="tp-hero yt-hero" aria-label="Newest from your subscriptions">
      {hero.poster && <img src={hero.poster} alt="" />}
      <div className="fade-l" /><div className="fade-b" />
      <div className="copy">
        <p className="yt-eyebrow">Newest from your subscriptions</p>
        <h1>{hero.title}</h1>
        {hero.subtitle && <div className="yt-ch"><Avatar title={hero.subtitle} src={(hero.channelId && (latestAvatars[hero.channelId] || starAvatars.get(hero.channelId))) || undefined} size="s" />{hero.subtitle}</div>}
        <div className="tp-meta">{[hero.duration && clock(hero.duration), ago(hero.publishedAt)].filter(Boolean).map((part, index) => <span key={index}>{index > 0 && <span className="dot yt-dot" aria-hidden="true" />}{part}</span>)}</div>
        <div className="tp-actions">
          <Button variant="primary" onClick={() => onOpen(hero)}><Play fill="currentColor" aria-hidden="true" />Play</Button>
          <RoundButton overArt label={`${heroSaved ? 'Remove from' : 'Add to'} Watch playlist`} aria-pressed={heroSaved} onClick={() => onFavorite(hero)}><ListPlus aria-hidden="true" /></RoundButton>
          {details && <RoundButton overArt label={`Details for ${hero.title}`} onClick={() => details.onDetails(hero)}><Info aria-hidden="true" /></RoundButton>}
        </div>
      </div>
    </section>}

    <div className={`tp-page yt-rows${hero ? ' under-hero' : ''}`}>
      {!hero && <div className="lib-pagehead"><h1>YouTube</h1></div>}
      <div className="yt-bar">
        <div className="tp-seg yt-tabs" role="group" aria-label="YouTube sections">{panes.filter(p => !shared || !personalPanes.includes(p.id)).map(p => <button type="button" key={p.id} aria-pressed={pane === p.id} onClick={() => changePane(p.id)}>{p.label}</button>)}</div>
        <form className="yt-search glass" role="search" onSubmit={search}>
          <Search aria-hidden="true" />
          <input type="search" aria-label="Search YouTube or paste a video link" placeholder="Search YouTube or paste a link" value={draft} onChange={e => setDraft(e.target.value)} enterKeyHint="search" />
        </form>
        {accounts.length > 1 && <select className="tp-input yt-account" aria-label="YouTube account" value={c?.id || ''} onChange={e => { setAccountId(e.target.value); setSelection(null); setCursor(null); }}>{accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select>}
        {!personal && !shared && <Button small onClick={onConnect}>Connect Google</Button>}
        {pane === 'home' && (personal || c?.youtubeHome) && !selection && <RefreshButton label="Refresh YouTube feed" disabled={busy} onRefresh={() => { setCursor(null); setRefresh(n => n + 1); }} />}
      </div>

      {selection && <div className="yt-selhead"><Button small onClick={() => { setSelection(null); setCursor(null); }}><ChevronLeft aria-hidden="true" />Back</Button><h2>{selection.title}</h2>
        {selection.kind === 'channel' && c && <RoundButton label={`${starred(selection.id) ? 'Unstar' : 'Star'} ${selection.title}`} aria-pressed={starred(selection.id)} onClick={() => onStar({ connectionId: c.id, kind: 'channel', id: selection.id, title: selection.title })}><Star fill={starred(selection.id) ? 'currentColor' : 'none'} aria-hidden="true" /></RoundButton>}</div>}
      {error && <div className="tp-note" role="alert"><div><b>YouTube</b><p>{error}</p></div><Button small onClick={reconnect ? onConnect : () => setRefresh(n => n + 1)}>{reconnect ? 'Reconnect Google' : 'Try again'}</Button></div>}
      {partial && <div className="tp-note" role="status"><p>Some channels could not load. Your other channels are shown below.</p></div>}

      {!c && pane !== 'history' ? <div className="lib-empty"><h2>YouTube is not connected</h2><p>Add a YouTube connection to watch here.</p><Button variant="primary" onClick={onConnect}>Connections</Button></div> : <>
        {needsGoogle && <div className="lib-empty"><h2>Connect Google for your channels</h2><p>Your Google connection gives TesPlay access to your subscriptions and playlists. Search and pasted links work without it.</p><Button variant="primary" onClick={onConnect}><Users aria-hidden="true" />Connections</Button></div>}
        {pane === 'home' && !selection && <>
          {shared && <div className="tp-note"><div><b>Shared with you</b><p>Search, open channels and play videos here. Subscriptions, playlists and suggestions stay with the owner.</p></div></div>}
          {c && !c.shared && <YouTubeHome key={c.id} connection={c} refresh={refresh} filter={items => filterYouTubeItems(items, hideYouTubeShorts, connections, rawLibrary.progress)}>{video}</YouTubeHome>}
          {newest.length > 1 && <Row id="yt-new" title="New from Your Subscriptions" grid="rail">{newest.slice(1, 13).map(video)}</Row>}
          {stars.length > 0 && <section className="tp-row" aria-labelledby="yt-starred"><div className="tp-rowhead"><h2 id="yt-starred">Starred Channels</h2>{!shared && <RowLink label="Edit" onClick={() => changePane('subscriptions')} />}</div>
            <div className="yt-stars">{stars.map(s => <button type="button" className="yt-star" key={s.id} onClick={() => choose({ id: s.id, title: s.title }, 'channel')}><Avatar title={s.title} src={starAvatars.get(s.id)} size="l" /><span className="n">{s.title}</span></button>)}</div></section>}
          {queue.length > 0 && watchPlaylist}
          {personal && homePlaylists.length > 0 && <Row id="yt-pl" title="Playlists" link={<RowLink label="See all" onClick={() => changePane('playlists')} />}>{homePlaylists.slice(0, 6).map(p => collection(p, 'playlist'))}</Row>}
          {visibleRows.map(row => <Row key={row.id} id={`yt-row-${row.id}`} title={row.title} grid="rail" link={<RowLink label="See all" onClick={() => choose(row, 'channel')} />}>{row.items.map(video)}</Row>)}
          {personal && !busy && !error && !stars.length && !visibleRows.length && <div className="lib-empty"><h2>No starred channels yet</h2><p>{hideYouTubeShorts && channelRows.length ? 'Short videos are hidden. Change this in Settings.' : 'Star subscriptions to see their latest videos here and on Home.'}</p><Button variant="primary" onClick={() => changePane('subscriptions')}><Star aria-hidden="true" />Star your channels</Button></div>}
        </>}
        {pane === 'subscriptions' && !selection && personal && <p className="sub yt-count">{total != null ? `${collections.length} of ${total} subscribed channels` : 'Your subscribed channels'} · Star a channel to include it in Home.</p>}
        {pane === 'playlists' && !selection && !needsGoogle && <>{queue.length > 0 ? watchPlaylist : <p className="tp-foot">Long-press any video and choose Add to Watch playlist. Videos play in this order.</p>}</>}
        {!selection && pane !== 'home' && collections.length > 0 && <Row id="yt-colls" title={pane === 'search' ? 'Channels' : pane === 'playlists' ? 'Your Playlists' : 'Channels'} grid={pane === 'playlists' ? 'c6' : 'c7'}>{ordered.map(value => collection(value, pane === 'playlists' ? 'playlist' : 'channel'))}</Row>}
        {(selection || pane === 'search' || pane === 'history') && visible.length > 0 && <Row id="yt-videos" title={selection ? 'Videos' : pane === 'history' ? 'Watched' : 'Videos'} grid="c4">{visible.map(video)}</Row>}
        {busy && <div className="lib-busy"><Busy label="Loading your YouTube…" /></div>}
        {!busy && !error && (selection || pane === 'search' || pane === 'history') && !visible.length && !collections.length && <div className="lib-empty"><h2>{pane === 'history' ? 'Nothing watched yet' : 'Nothing here yet'}</h2><p>{hideYouTubeShorts && unfiltered.length ? 'Short videos are hidden. Change this in Settings or load more videos.' : pane === 'history' ? 'Videos you watch in TesPlay appear here.' : 'Search for a video or choose another channel.'}</p></div>}
        {next && <div className="lib-more"><Button disabled={busy} onClick={() => setCursor(next)}>Load more</Button></div>}
      </>}
    </div>
  </div>;
}
