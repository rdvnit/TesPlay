import './live-tv.css';
import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Ref } from 'react';
import { ArrowDown, ArrowUp, Bookmark, ChevronLeft, ChevronRight, ChevronUp, Eye, EyeOff, List, Maximize, Play, Search, Star } from 'lucide-react';
import { api, errorMessage } from './api';
import { Busy, Empty, RefreshButton } from './components';
import { invalidateHomePreview } from './home-library';
import { librarySources } from './library-browser';
import { canLive } from './iptv-library';
import { recall, screenKey, screenWriter } from './screen-cache';
import { itemKey } from './types';
import type { Connection, Library, LiveLayout, MediaItem, Starred } from './types';
import { Button, SegmentedControl, Thumb } from './design/ui';
import LongList from './LongList';
import LiveGuide, { LogoTile } from './LiveGuide';
import type { GuideRow } from './LiveGuide';
import { answersAtOnce, titleMatches } from './global-search';
import { reminderKey, type Reminder } from './reminders';
import { arrange, canCatchUp, catchupItem, channelCategoryKey, clock, emptyLiveLayout, fixedCategory, moveKey, toggleKey, dvrProgrammes, epgProgrammes, favouriteChannels, groupStarred, isLiveIptv, liveCategories, minutesLeft, onAir, progressAt, timeRange } from './live-tv';
import type { CategoryResult, DvrChannel, LiveCategory, Programme } from './live-tv';

type Mode = 'list' | 'grid' | 'guide';
type Page = { items: MediaItem[]; hasMore: boolean; page: number };
type Request = { key: string; connection: Connection; params: Record<string, string> };
const PAGE = 100;
const ALL: LiveCategory = { key: 'all', name: 'All channels' };
const nowSeconds = () => Date.now() / 1000;

const sourceLabel = (c: Connection) => c.type === 'freetv' ? 'Free TV' : isLiveIptv(c) ? 'IPTV' : c.name;
const listJoin = (parts: string[]) => parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
const groupOf = (item: MediaItem) => item.categoryLabel || (item.category && !item.category.includes(':') && item.category !== '__ungrouped__' ? item.category : item.source);

type LiveResult = CategoryResult & { items: MediaItem[]; hasMore?: boolean };
const requestFor = (c: Connection, extra: Record<string, string> = {}): Request => ({ key: `${c.id}|${extra.category || ''}`, connection: c,
  params: { connectionId: c.id, kind: 'live', limit: String(PAGE), ...(c.type === 'channels' ? { parentId: 'channels:live' } : {}), ...extra } });
const cacheKey = (r: Request) => screenKey('live', r.connection, r.params.category || '');
const firstPage = (result: LiveResult): Page => ({ items: result.items, hasMore: !!result.hasMore, page: 1 });
const knownPages = (requests: Request[], query: string): Record<string, Page> => Object.fromEntries((query ? [] : requests).flatMap(r => { const result = recall<LiveResult>(cacheKey(r)); return result ? [[r.key, firstPage(result)]] : []; }));
const knownMeta = (sources: Connection[], query: string): Record<string, CategoryResult> => Object.fromEntries((query ? [] : sources).flatMap(c => { const result = recall<LiveResult>(cacheKey(requestFor(c))); return result ? [[c.id, { categories: result.categories, total: result.total }]] : []; }));
const guideOf = (channels: DvrChannel[]) => new Map(channels.map(channel => [channel.id, dvrProgrammes(channel)]));

const epgCache = new Map<string, { at: number; programmes: Programme[] }>();
const EPG_TTL = 15 * 60_000;
function useXtreamEpg() {
  const [, setVersion] = useState(0);
  const queue = useRef<MediaItem[]>([]), active = useRef(0), pending = useRef(new Set<string>()), held = useRef(0);
  const pump = useCallback(() => {
    while (!held.current && active.current < 3 && queue.current.length) {
      const item = queue.current.shift()!, key = itemKey(item);
      active.current++;
      void api<{ programs: { title: string; start: string; end: string; description?: string }[] }>(`/epg?${new URLSearchParams({ connectionId: item.connectionId || '', itemId: item.id })}`)
        .then(r => epgCache.set(key, { at: Date.now(), programmes: epgProgrammes(r.programs) }))
        .catch(() => epgCache.set(key, { at: Date.now(), programmes: [] }))
        .finally(() => { active.current--; pending.current.delete(key); setVersion(v => v + 1); pump(); });
    }
  }, []);
  useEffect(() => () => { queue.current = []; clearTimeout(held.current); }, []);
  const hold = useCallback(() => { clearTimeout(held.current); held.current = window.setTimeout(() => { held.current = 0; pump(); }, 300); }, [pump]);
  const want = useCallback((item: MediaItem, first = false) => {
    if (item.providerType !== 'xtream' && item.providerType !== 'm3u') return;
    const key = itemKey(item), hit = epgCache.get(key);
    if (hit && Date.now() - hit.at < EPG_TTL || pending.current.has(key)) return;
    pending.current.add(key);
    if (first) queue.current.unshift(item); else queue.current.push(item);
    pump();
  }, [pump]);
  const drop = useCallback((key: string) => {
    const index = queue.current.findIndex(item => itemKey(item) === key);
    if (index >= 0) { queue.current.splice(index, 1); pending.current.delete(key); }
  }, []);
  return useMemo(() => ({ want, drop, hold, get: (item: MediaItem) => epgCache.get(itemKey(item))?.programmes }), [want, drop, hold]);
}

type ChannelProps = { item: MediaItem; itemKey: string; current?: Programme; progress?: number; rowRef: Ref<HTMLElement>; onPick: (item: MediaItem, full?: boolean) => void };
const ChannelRow = memo(function ChannelRow({ item, itemKey, current, progress, on, rowRef, onPick }: ChannelProps & { on: boolean }) {
  return <button type="button" data-key={itemKey} ref={rowRef as Ref<HTMLButtonElement>} className={`lv-row${on ? ' is-on' : ''}`} aria-pressed={on}
    onClick={() => onPick(item)} onDoubleClick={() => onPick(item, true)}>
    <LogoTile src={item.poster} title={item.title} />
    <span className="lv-txt">
      {current ? <>
        <span className="sub">{item.title}</span><b>{current.title}</b><span className="sub">{timeRange(current)}</span>
        <span className="lv-bar" aria-hidden="true"><i style={{ width: `${progress}%` }} /></span>
      </> : <><b>{item.title}</b><span className="sub">{groupOf(item)}</span></>}
    </span>
  </button>;
});
const ChannelCard = memo(function ChannelCard({ item, itemKey, current, progress, rowRef, onPick }: ChannelProps) {
  return <div data-key={itemKey} ref={rowRef as Ref<HTMLDivElement>}>
    <button type="button" className="tp-card" onClick={() => onPick(item)} aria-label={`Watch ${item.title}`}>
      <Thumb src={item.poster} title={item.title} format="logo" />
      <span className="tp-cardtext"><b>{item.title}</b><span>{current?.title || groupOf(item)}</span>
        {current && <span className="lv-bar" aria-hidden="true"><i style={{ width: `${progress}%` }} /></span>}</span>
    </button>
  </div>;
});

export default function LiveTV({ connections, library, query: globalQuery, canManage, edit, onEdit, onOpen, onFavorite, onStar, onConnect, onPreview, previewKey, onExpand, onStopPreview, reminders = [], onRemind }: {
  connections: Connection[]; library: Library; query: string; canManage: boolean; edit: boolean; onEdit: () => void;
  onOpen: (item: MediaItem) => void; onFavorite: (item: MediaItem) => void; onStar: (s: Starred) => void | Promise<void>; onConnect: () => void;
  onPreview?: (item: MediaItem, dock: HTMLElement) => void;
  previewKey?: string;
  onExpand?: () => void;
  onStopPreview?: () => void;
  reminders?: Reminder[];
  onRemind?: (channel: MediaItem, programme: Programme) => void;
}) {
  const dockRef = useRef<HTMLDivElement | null>(null);
  const stopPreview = useRef(onStopPreview);
  stopPreview.current = onStopPreview;
  const dockBox = useCallback((element: HTMLDivElement | null) => { dockRef.current = element; if (!element) stopPreview.current?.(); }, []);
  const sources = useMemo(() => librarySources(connections).filter(canLive), [connections]);
  const [mode, setMode] = useState<Mode>('list');
  const [shift, setShift] = useState(0);
  const [category, setCategory] = useState<LiveCategory>(ALL), [catsOpen, setCatsOpen] = useState(false);
  const [draft, setDraft] = useState(globalQuery), [query, setQuery] = useState(globalQuery), [refresh, setRefresh] = useState(0);
  const [pages, setPages] = useState<Record<string, Page>>(() => knownPages(sources.map(c => requestFor(c)), query)), [pending, setPending] = useState<string[]>([]), [errors, setErrors] = useState<Record<string, string>>({});
  const [meta, setMeta] = useState<Record<string, CategoryResult>>(() => knownMeta(sources, query)), [dvr, setDvr] = useState<Record<string, Map<string, Programme[]>>>(() => Object.fromEntries(sources.flatMap(c => { const channels = recall<DvrChannel[]>(screenKey('guide', c)); return channels ? [[c.id, guideOf(channels)]] : []; })));
  const [selectedKey, setSelectedKey] = useState(''), [now, setNow] = useState(nowSeconds);
  const lastRefresh = useRef(refresh), loading = useRef(new Set<string>()), generation = useRef(0), shownFor = useRef<Request[] | null>(null);
  const stageRef = useRef<HTMLElement>(null), pillRef = useRef<HTMLButtonElement>(null), popRef = useRef<HTMLDivElement>(null);
  const epg = useXtreamEpg();
  const [layout, setLayout] = useState<LiveLayout>(() => library.liveLayout || emptyLiveLayout());
  const [editCats, setEditCats] = useState(false), [editChannels, setEditChannels] = useState(false), [layoutError, setLayoutError] = useState('');
  useEffect(() => { if (edit) { setMode('list'); setEditChannels(true); setEditCats(true); onEdit(); } }, [edit, onEdit]);
  useEffect(() => { if (library.liveLayout) setLayout(library.liveLayout); }, [library.liveLayout]);
  const saveLayout = (next: LiveLayout) => {
    const before = layout;
    setLayout(next); setLayoutError('');
    void api<{ liveLayout: LiveLayout }>('/library/live-layout', { liveLayout: next }, 'PUT')
      .then(r => setLayout(r.liveLayout)).catch(e => { setLayout(before); setLayoutError(errorMessage(e)); });
  };

  useEffect(() => { const t = setTimeout(() => setQuery(draft.trim()), sources.every(answersAtOnce) ? 60 : 300); return () => clearTimeout(t); }, [draft, sources]);
  useEffect(() => setDraft(globalQuery), [globalQuery]);
  useEffect(() => { const t = setInterval(() => setNow(nowSeconds()), 30_000); return () => clearInterval(t); }, []);

  const requests = useMemo((): Request[] => {
    const find = (id: string) => sources.find(c => c.id === id);
    if (category.key === 'favourites') return [];
    if (category.connectionId) { const c = find(category.connectionId); return c ? [requestFor(c)] : []; }
    if (category.sources) return category.sources.flatMap(s => { const c = find(s.connectionId); return c ? [requestFor(c, { category: s.id })] : []; });
    return sources.map(c => requestFor(c));
  }, [category, sources]);

  const fetchPage = useCallback((r: Request, page: number, force: boolean, signal?: AbortSignal) =>
    api<LiveResult>(`/catalog?${new URLSearchParams({ ...r.params, q: query, page: String(page), ...(force ? { refresh: '1' } : {}) })}`, undefined, undefined, signal), [query]);

  useEffect(() => {
    const controller = new AbortController(), run = ++generation.current;
    const force = refresh !== lastRefresh.current; lastRefresh.current = refresh;
    const cache = screenWriter(), known = force ? {} : knownPages(requests, query), mounted = generation.current > 1;
    loading.current.clear(); setErrors(previous => Object.keys(previous).length ? {} : previous);
    const narrowing = !force && !!query && shownFor.current === requests; shownFor.current = requests;
    if (mounted) {
      setPages(previous => narrowing ? Object.fromEntries(Object.entries(previous).map(([key, page]) => [key, { items: page.items.filter(item => titleMatches(item, query)), hasMore: false, page: 1 }])) : known);
      if (!force) setMeta(previous => ({ ...previous, ...knownMeta(requests.filter(r => !r.params.category).map(r => r.connection), query) }));
    }
    setPending(requests.filter(r => !known[r.key]).map(r => r.key));
    for (const r of requests) void fetchPage(r, 1, force, controller.signal).then(result => {
      if (controller.signal.aborted || run !== generation.current) return;
      if (force) invalidateHomePreview(r.connection.id);
      const before = known[r.key]?.items, kept = query ? result : cache.keep(cacheKey(r), result);
      if (kept.items === before) return;
      setPages(previous => ({ ...previous, [r.key]: firstPage(kept) }));
      if (!r.params.category) setMeta(previous => ({ ...previous, [r.connection.id]: { categories: result.categories, total: result.total } }));
    }).catch(e => { if (controller.signal.aborted) return; if (cache.refused(cacheKey(r), e)) setPages(({ [r.key]: _, ...previous }) => previous); setErrors(previous => ({ ...previous, [r.connection.id]: errorMessage(e) })); })
      .finally(() => { if (!controller.signal.aborted) setPending(previous => previous.includes(r.key) ? previous.filter(key => key !== r.key) : previous); });
    return () => controller.abort();
  }, [requests, fetchPage, refresh, query]);

  const loadMore = useCallback(() => {
    const run = generation.current;
    for (const r of requests) {
      const current = pages[r.key];
      if (!current?.hasMore || loading.current.has(r.key)) continue;
      loading.current.add(r.key);
      void fetchPage(r, current.page + 1, false).then(result => {
        if (run !== generation.current) return;
        setPages(previous => previous[r.key]?.page === current.page ? { ...previous, [r.key]: { items: [...previous[r.key].items, ...result.items], hasMore: !!result.hasMore, page: current.page + 1 } } : previous);
      }).catch(e => { if (run === generation.current) setErrors(previous => ({ ...previous, [r.connection.id]: errorMessage(e) })); })
        .finally(() => loading.current.delete(r.key));
    }
  }, [requests, pages, fetchPage]);

  const slot = Math.floor(now / 1800);
  const dvrSources = useMemo(() => sources.filter(c => c.type === 'channels'), [sources]);
  useEffect(() => {
    const controller = new AbortController(), cache = screenWriter();
    for (const c of dvrSources) void api<{ channels: DvrChannel[] }>(`/channels/${encodeURIComponent(c.id)}/guide?hours=3`, undefined, undefined, controller.signal)
      .then(r => { const before = recall(screenKey('guide', c)), kept = cache.keep(screenKey('guide', c), r.channels); setDvr(previous => previous[c.id] && kept === before ? previous : { ...previous, [c.id]: guideOf(kept) }); })
      .catch(() => {});
    return () => controller.abort();
  }, [dvrSources, slot, refresh]);

  const saved = useMemo(() => [...library.favorites, ...(library.queue || [])], [library.favorites, library.queue]);
  const savedKeys = useMemo(() => new Set(saved.map(itemKey)), [saved]);
  const favourites = useMemo(() => favouriteChannels(saved, sources).map(item => item.providerType ? item : { ...item, providerType: sources.find(c => c.id === item.connectionId)?.type }), [saved, sources]);
  const allCategories = useMemo(() => liveCategories(sources, meta, favourites.length), [sources, meta, favourites.length]);
  const categories = useMemo(() => {
    const fixed = allCategories.filter(c => fixedCategory(c.key)), rest = allCategories.filter(c => !fixedCategory(c.key) && (editCats || !layout.hiddenCategories.includes(c.key)));
    return [...fixed, ...arrange(rest, c => c.key, layout.categoryOrder)];
  }, [allCategories, layout, editCats]);
  const items = useMemo(() => {
    const list = category.key === 'favourites' ? favourites.filter(i => !query || i.title.toLowerCase().includes(query.toLowerCase())) : requests.flatMap(r => pages[r.key]?.items || []);
    const unique = [...new Map(list.map(item => [itemKey(item), item])).values()];
    const shown = editChannels ? unique : unique.filter(item => !layout.hiddenChannels.includes(itemKey(item))
      && (category.key !== 'all' || !layout.hiddenCategories.includes(channelCategoryKey(item, sources))));
    return arrange(shown, itemKey, layout.channelOrder[category.key] || []);
  }, [category.key, favourites, query, requests, pages, layout, editChannels, sources]);
  const hasMore = requests.some(r => pages[r.key]?.hasMore);
  const selected = items.find(item => itemKey(item) === selectedKey) || items[0];
  const programmesFor = (item: MediaItem) => item.providerType === 'channels' ? dvr[item.connectionId || '']?.get(item.id) : item.providerType === 'xtream' || item.providerType === 'm3u' ? epg.get(item) : undefined;
  const guided = (item: MediaItem) => ['channels', 'xtream', 'm3u'].includes(item.providerType || '');
  const canGuide = sources.some(c => ['channels', 'xtream', 'm3u'].includes(c.type));
  const shownMode = mode === 'guide' && !canGuide ? 'list' : mode;

  useEffect(() => { if (selected) epg.want(selected, true); }, [selected, epg]);

  const byKey = useRef(new Map<string, MediaItem>());
  byKey.current = useMemo(() => new Map(items.map(item => [itemKey(item), item])), [items]);
  const rowObserver = useRef<IntersectionObserver | null>(null);
  useEffect(() => () => rowObserver.current?.disconnect(), []);
  const observeRow = useCallback((element: HTMLElement | null) => {
    if (!element || typeof IntersectionObserver === 'undefined') return;
    rowObserver.current ??= new IntersectionObserver(entries => {
      for (const entry of entries) {
        const key = (entry.target as HTMLElement).dataset.key || '', item = byKey.current.get(key);
        if (entry.isIntersecting && item) epg.want(item); else epg.drop(key);
      }
    }, { rootMargin: '120px 0px' });
    const observer = rowObserver.current;
    observer.observe(element);
    return () => { observer.unobserve(element); epg.drop(element.dataset.key || ''); };
  }, [epg]);

  const moreRef = useRef(loadMore); moreRef.current = loadMore;
  const observeEnd = useCallback((element: HTMLElement | null) => {
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) moreRef.current(); }, { rootMargin: '600px 0px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!catsOpen) return;
    popRef.current?.querySelector<HTMLButtonElement>('.lv-cat.is-on')?.focus();
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !popRef.current?.contains(event.target as Node) && !pillRef.current?.contains(event.target as Node)) {
        setCatsOpen(false); if (event instanceof KeyboardEvent) pillRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close); };
  }, [catsOpen]);

  const choose = (next: LiveCategory) => { setCategory(next); setSelectedKey(''); setCatsOpen(false); };
  const select = (item: MediaItem) => {
    setSelectedKey(itemKey(item));
    if (window.matchMedia('(max-width: 900px)').matches) stageRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  const rowActions = useRef<{ row: ChannelProps['onPick']; open: ChannelProps['onPick'] }>(null!);
  rowActions.current = {
    row: (item, full) => {
      if (!full) select(item);
      if (!onPreview || !dockRef.current) { if (full) onOpen(item); return; }
      const dock = dockRef.current;
      startTransition(() => { onPreview(item, dock); if (full) onExpand?.(); });
    },
    open: item => onOpen(item),
  };
  const pickRow = useCallback((item: MediaItem, full?: boolean) => rowActions.current.row(item, full), []);
  const openCard = useCallback((item: MediaItem) => rowActions.current.open(item), []);
  const reminderKeys = useMemo(() => new Set(reminders.map(r => r.key)), [reminders]);
  const reminded = useCallback((row: GuideRow, programme: Programme) => reminderKeys.has(reminderKey(row.item, programme)), [reminderKeys]);
  const starGroup = async (group: LiveCategory) => {
    const sourcesOf = group.sources || [], starred = groupStarred(library.stars, sourcesOf);
    for (const source of sourcesOf) if (groupStarred(library.stars, [source]) === starred) await onStar({ ...source, kind: 'category', title: group.name });
  };
  const currentCount = categories.find(c => c.key === category.key)?.count;
  const time = new Date(now * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const modes = [{ value: 'list', label: 'List' }, { value: 'grid', label: 'Grid' }, ...(canGuide ? [{ value: 'guide', label: 'Guide' }] : [])] as { value: Mode; label: string }[];

  if (!sources.length) return <div className="tp lv">
    <div className="tp-page lv-page"><Empty title="No live channels yet" action={<Button small onClick={onConnect}>Connections</Button>}>Add an IPTV playlist or Channels DVR, or ask your server owner to share one.</Empty></div>
  </div>;

  const info = (item: MediaItem, compact = false) => {
    const { current, next } = onAir(programmesFor(item), now);
    return <>
      <div className="lv-info">
        <span className="sub lv-from">{[item.title, item.source].filter(Boolean).join(' · ')}</span>
        <h2 id="lv-now">{current?.title || item.title}</h2>
        {current && <span className="sub lv-when">{timeRange(current)} · {minutesLeft(current, now)} min left</span>}
        {current?.episodeTitle && <span className="sub lv-when">{current.episodeTitle}</span>}
        {current?.description && <p className="sub">{current.description}</p>}
      </div>
      {!compact && next.length > 0 && <div className="lv-next">
        <span className="eyebrow">Up next</span>
        {next.map(p => <div className="lv-nrow" key={p.start}><span className="sub">{clock(p.start)}</span><b>{p.title}</b></div>)}
      </div>}
    </>;
  };
  const previewing = (item: MediaItem) => !!onPreview && previewKey === itemKey(item);
  const preview = (item: MediaItem, docking = false) => {
    const { current } = onAir(programmesFor(item), now), image = current?.image;
    const button = <button type="button" className="lv-preview" onClick={() => docking && onPreview && dockRef.current ? onPreview(item, dockRef.current) : onOpen(item)} aria-label={`Watch ${item.title}`}>
      <Thumb src={image || item.poster} title={item.title} format={image ? 'landscape' : 'logo'}
        topRight={image && item.poster ? <LogoTile src={item.poster} title={item.title} /> : undefined}>
        {item.subtitle === 'HD' && <div className="lv-tags"><span className="tp-tag">HD</span></div>}
      </Thumb>
    </button>;
    return docking ? <div className="lv-dockwrap">{button}<div className="lv-dock" ref={dockBox} /></div> : button;
  };
  const isSaved = (item: MediaItem) => savedKeys.has(itemKey(item));
  const sideButtons = (item: MediaItem) => <div className="lv-side">
    <button type="button" className="lv-sidebtn" onClick={() => previewing(item) ? onExpand?.() : onOpen(item)}><span className="tp-btn primary tp-round" aria-hidden="true">{previewing(item) ? <Maximize /> : <Play fill="currentColor" />}</span>{previewing(item) ? 'Full screen' : 'Play'}</button>
    <button type="button" className="lv-sidebtn" aria-pressed={isSaved(item)} onClick={() => onFavorite(item)}>
      <span className="tp-btn glass tp-round" aria-hidden="true"><Bookmark fill={isSaved(item) ? 'currentColor' : 'none'} /></span>{isSaved(item) ? 'In My List' : 'Add to list'}
    </button>
  </div>;

  const keys = editChannels ? items.map(itemKey) : [];
  const loadingFirst = pending.length > 0 && !items.length;
  const maxCatchup = Math.max(0, ...items.map(item => item.catchupDays || 0));
  return <div className="tp lv">
    <div className="tp-page lv-page">
      <div className="lv-top">
        <div className="du-pagehead"><h1>Live TV</h1><p className="lv-today"><span className="du-live-dot" aria-hidden="true" /><b>Live now</b> · {time} · {listJoin([...new Set(sources.map(sourceLabel))])}</p></div>
        <div className="lv-tools">
          <label className="lv-search"><Search aria-hidden="true" /><input className="tp-input" type="search" value={draft} placeholder="Search channels" aria-label="Search channels" onChange={e => { epg.hold(); setDraft(e.target.value); }} /></label>
          <RefreshButton label="Refresh channels" disabled={pending.length > 0} onRefresh={() => setRefresh(value => value + 1)} />
          {shownMode === 'guide' && <div className="lv-shift" role="group" aria-label="Guide time">
            <button type="button" className="icon-button" aria-label="Earlier" disabled={shift <= -24 * maxCatchup} onClick={() => setShift(s => s - 3)}><ChevronLeft aria-hidden="true" /></button>
            <button type="button" className="tp-btn small" disabled={!shift} onClick={() => setShift(0)}>Now</button>
            <button type="button" className="icon-button" aria-label="Later" disabled={shift >= 48} onClick={() => setShift(s => s + 3)}><ChevronRight aria-hidden="true" /></button>
          </div>}
          {shownMode === 'list' && <button type="button" className="tp-btn small" aria-pressed={editChannels} onClick={() => { setEditChannels(on => !on); if (editChannels) setEditCats(false); }}>{editChannels ? 'Done' : 'Edit'}</button>}
          <SegmentedControl label="Layout" value={shownMode} options={modes} onChange={setMode} className="lv-seg" />
        </div>
      </div>

      {sources.map(c => errors[c.id] && <div className="lv-note" role="alert" key={c.id}><b>{c.name}</b><span>{errors[c.id]}</span></div>)}
      {layoutError && <div className="lv-note" role="alert"><b>Your channel layout wasn't saved</b><span>{layoutError}</span></div>}

      {loadingFirst ? <Busy label="Loading channels…" /> : !items.length ? <Empty title={query ? 'No matching channels' : category.key === 'favourites' ? 'No saved channels' : 'No channels here'}
        action={<Button small onClick={() => query ? setDraft('') : choose(ALL)}>{query ? 'Clear search' : 'All channels'}</Button>}>
        {query ? `Nothing in ${category.name} matches “${query}”.` : 'Choose another category.'}
      </Empty> : shownMode === 'list' && selected ? <div className="lv-body">
        <section className="lv-list" aria-label="Channels">
          <LongList items={items} size={20} rowHeight={96} className="lv-rows" render={item => {
            const key = itemKey(item), { current } = onAir(programmesFor(item), now), on = item === selected;
            if (editChannels) {
              const hidden = layout.hiddenChannels.includes(key), index = keys.indexOf(key);
              const move = (delta: -1 | 1) => saveLayout({ ...layout, channelOrder: { ...layout.channelOrder, [category.key]: moveKey(keys, layout.channelOrder[category.key] || [], key, delta) } });
              return <div key={key} data-key={key} ref={observeRow} className={`lv-row lv-editrow${hidden ? ' is-hidden' : ''}`}>
                <LogoTile src={item.poster} title={item.title} />
                <span className="lv-txt"><b>{item.title}</b><span className="sub">{hidden ? 'Hidden' : groupOf(item)}</span></span>
                <span className="lv-edit">
                  <button type="button" className="icon-button" aria-label={`Move ${item.title} up`} disabled={index === 0} onClick={() => move(-1)}><ArrowUp aria-hidden="true" /></button>
                  <button type="button" className="icon-button" aria-label={`Move ${item.title} down`} disabled={index === keys.length - 1} onClick={() => move(1)}><ArrowDown aria-hidden="true" /></button>
                  <button type="button" className="icon-button" aria-pressed={hidden} aria-label={`${hidden ? 'Show' : 'Hide'} ${item.title}`} onClick={() => saveLayout({ ...layout, hiddenChannels: toggleKey(layout.hiddenChannels, key) })}>{hidden ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}</button>
                </span>
              </div>;
            }
            return <ChannelRow key={key} itemKey={key} item={item} current={current} progress={current && progressAt(current, now)} on={on} rowRef={observeRow} onPick={pickRow} />;
          }} />
          {hasMore && <div ref={observeEnd} className="lv-more"><Busy label="Loading more channels…" /></div>}
        </section>
        <section className="lv-stagewrap" ref={stageRef} aria-labelledby="lv-now">
          <div className="lv-stage">{preview(selected, true)}{sideButtons(selected)}</div>
          {info(selected)}
        </section>
      </div> : shownMode === 'grid' ? <>
        <div className="lv-gridlist">
          <LongList items={items} size={60} rowHeight={24} className="tp-grid c6 lv-grid" render={item => {
            const key = itemKey(item), { current } = onAir(programmesFor(item), now);
            return <ChannelCard key={key} itemKey={key} item={item} current={current} progress={current && progressAt(current, now)} rowRef={observeRow} onPick={openCard} />;
          }} />
        </div>
        {hasMore && <div ref={observeEnd} className="lv-more"><Busy label="Loading more channels…" /></div>}
      </> : selected && <>
        <section className="lv-strip" aria-labelledby="lv-now">
          {preview(selected)}
          <div className="lv-stripinfo">{info(selected, true)}<div><Button variant="primary" small onClick={() => onOpen(selected)}><Play fill="currentColor" aria-hidden="true" />Watch</Button></div></div>
        </section>
        <LiveGuide now={now} shiftHours={shift} selectedKey={itemKey(selected)} rowRef={observeRow}
          rows={items.map((item): GuideRow => ({ key: itemKey(item), item, programmes: programmesFor(item), noGuide: !guided(item) }))}
          reminded={reminded}
          onSelect={(row, programme) => programme && programme.start > now && onRemind ? onRemind(row.item, programme)
            : programme && canCatchUp(row.item, programme, now) && programme.end <= now ? onOpen(catchupItem(row.item, programme))
            : programme && programme.start <= now && now < programme.end && itemKey(row.item) === itemKey(selected) ? onOpen(row.item) : setSelectedKey(row.key)} />
        {hasMore && <div ref={observeEnd} className="lv-more"><Busy label="Loading more channels…" /></div>}
      </>}
    </div>

    {catsOpen && <div className="glass-strong lv-cats" id="lv-cats" role="dialog" aria-label="Channel categories" ref={popRef}>
      <div className="lv-catshead"><b>Categories</b>{sources.some(isLiveIptv) && !editCats && <span className="sub">From your IPTV playlists</span>}
        <button type="button" className="tp-btn small" aria-pressed={editCats} onClick={() => setEditCats(on => !on)}>{editCats ? 'Done' : 'Edit'}</button></div>
      <div className="lv-catlist">
        {categories.map(entry => {
          const starred = entry.sources ? groupStarred(library.stars, entry.sources) : false;
          if (editCats && !fixedCategory(entry.key)) {
            const hidden = layout.hiddenCategories.includes(entry.key), keys = categories.filter(c => !fixedCategory(c.key)).map(c => c.key), index = keys.indexOf(entry.key);
            const move = (delta: -1 | 1) => saveLayout({ ...layout, categoryOrder: moveKey(keys, layout.categoryOrder, entry.key, delta) });
            return <div className={`lv-catrow${hidden ? ' is-hidden' : ''}`} key={entry.key}>
              <span className="lv-cat lv-catname"><span>{entry.name}</span></span>
              <button type="button" className="lv-catstar" aria-label={`Move ${entry.name} up`} disabled={index === 0} onClick={() => move(-1)}><ArrowUp aria-hidden="true" /></button>
              <button type="button" className="lv-catstar" aria-label={`Move ${entry.name} down`} disabled={index === keys.length - 1} onClick={() => move(1)}><ArrowDown aria-hidden="true" /></button>
              <button type="button" className={`lv-catstar${hidden ? '' : ' is-on'}`} aria-pressed={hidden} aria-label={`${hidden ? 'Show' : 'Hide'} ${entry.name}`} onClick={() => saveLayout({ ...layout, hiddenCategories: toggleKey(layout.hiddenCategories, entry.key) })}>{hidden ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}</button>
            </div>;
          }
          return <div className="lv-catrow" key={entry.key}>
            <button type="button" className={`lv-cat${entry.key === category.key ? ' is-on' : ''}`} aria-pressed={entry.key === category.key} onClick={() => choose(entry)}>
              <span>{entry.name}</span>{entry.count !== undefined && <span className="lv-catn">{entry.count}</span>}
            </button>
            {entry.sources && <button type="button" className={`lv-catstar${starred ? ' is-on' : ''}`} aria-pressed={starred} aria-label={`${starred ? 'Unstar' : 'Star'} ${entry.name}`} title={starred ? 'Shown on Home' : 'Show on Home'} onClick={() => void starGroup(entry)}>
              <Star fill={starred ? 'currentColor' : 'none'} aria-hidden="true" />
            </button>}
          </div>;
        })}
      </div>
      {canManage && sources.some(isLiveIptv) && <button type="button" className="lv-catfoot" onClick={onConnect}>Hide groups you never watch in your IPTV connection settings</button>}
    </div>}
    <button type="button" ref={pillRef} className="tp-btn glass lv-catpill" aria-expanded={catsOpen} aria-controls="lv-cats" onClick={() => setCatsOpen(open => !open)}>
      <List aria-hidden="true" />Category: {category.name}{currentCount !== undefined && ` · ${currentCount}`}<ChevronUp aria-hidden="true" className="lv-chev" />
    </button>
  </div>;
}
