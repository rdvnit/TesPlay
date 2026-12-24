import './search.css';
import { startTransition, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ReactNode, RefObject } from 'react';
import { Search as SearchIcon, X } from 'lucide-react';
import { api, errorMessage } from './api';
import { Busy } from './components';
import { tintTile } from './design/logo-gradient';
import { Button } from './design/ui';
import type { TileActions } from './LibraryTile';
import { itemKey } from './types';
import { filterYouTubeItems } from './youtube-visibility';
import { clock, itemKind, searchBuckets } from './library-rows';
import type { Connection, Library, MediaItem } from './types';
import { answersAtOnce, likelyGroup, searchConnection, settledGroup, titleMatches } from './global-search';
import { mergeDuplicates } from './duplicates';
import type { SearchAnswer, SearchGroup, SearchChannel } from './global-search';

type Filter = 'all' | 'movies' | 'series' | 'live' | 'youtube';
const filters: { id: Filter; label: string }[] = [{ id: 'all', label: 'Everything' }, { id: 'movies', label: 'Movies' }, { id: 'series', label: 'Series' }, { id: 'live', label: 'Live TV' }, { id: 'youtube', label: 'YouTube' }];
const initials = (text: string) => text.split(/\s+/).filter(Boolean).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase();
const ago = (iso?: string) => {
  const time = Date.parse(iso || ''); if (!time) return '';
  const hours = (Date.now() - time) / 3600e3;
  return hours < 1 ? 'Just now' : hours < 24 ? `${Math.floor(hours)} h ago` : hours < 48 ? 'Yesterday' : new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};
const request = <T,>(path: string, signal: AbortSignal) => api<T>(path, undefined, undefined, signal);
const failedGroup = (c: Connection, e: unknown): SearchGroup => ({ id: c.id, title: c.type === 'youtube' ? 'YouTube' : c.name, connection: c, items: [], path: '', page: 1, error: errorMessage(e) });

export default function Search({ value, onChange, onClose, inputRef, query, connections, library, hideYouTubeShorts = false, actions, onChannel }: {
  value: string; onChange: (value: string) => void; onClose: () => void; inputRef?: RefObject<HTMLInputElement | null>;
  query: string; connections: Connection[]; library: Library; hideYouTubeShorts?: boolean; actions: TileActions; onChannel: (c: Connection, channel: SearchChannel) => void;
}) {
  const [text, setText] = useState(value), typed = text.trim();
  const change = (next: string) => { setText(next); startTransition(() => onChange(next)); };
  const currentQuery = useRef(typed); currentQuery.current = typed;
  const moreController = useRef<AbortController | null>(null);
  const [answers, setAnswers] = useState<SearchAnswer[]>([]), latestAnswers = useRef(answers); latestAnswers.current = answers;
  const running = useRef<AbortController[]>([]);
  const [groups, setGroups] = useState<SearchGroup[]>([]), [pending, setPending] = useState<string[]>([]), [asked, setAsked] = useState(''), [loadingMore, setLoadingMore] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  useEffect(() => () => { for (const controller of [...running.current, moreController.current]) controller?.abort(); }, []);
  useEffect(() => {
    moreController.current?.abort(); setLoadingMore(null);
    const controller = new AbortController(); running.current.push(controller);
    while (running.current.length > (typed ? 4 : 0)) running.current.shift()!.abort();
    if (typed) for (const c of connections.filter(answersAtOnce)) {
      const known = settledGroup(latestAnswers.current, c, typed);
      if (known && !known.error) continue;
      const add = (group: SearchGroup) => { if (!controller.signal.aborted) setAnswers(list => [{ query: typed, group }, ...list.filter(a => a.group.connection !== c || a.query !== typed)].slice(0, 200)); };
      void searchConnection(c, typed, request, controller.signal).then(([group]) => add(group), e => add(failedGroup(c, e)));
    }
  }, [connections, typed]);
  useEffect(() => {
    const controller = new AbortController(), slow = query ? connections.filter(c => !answersAtOnce(c)) : []; setGroups([]); setAsked(query);
    setPending(slow.map(c => c.id));
    for (const c of slow) void searchConnection(c, query, request, controller.signal)
      .then(rows => { if (!controller.signal.aborted) setGroups(g => [...g, ...rows]); })
      .catch(e => { if (!controller.signal.aborted) setGroups(g => [...g, failedGroup(c, e)]); })
      .finally(() => { if (!controller.signal.aborted) setPending(p => p.filter(id => id !== c.id)); });
    return () => controller.abort();
  }, [connections, query]);
  const more = async (group: SearchGroup) => {
    const update = (change: (row: SearchGroup) => SearchGroup) => {
      if (answersAtOnce(group.connection)) setAnswers(list => list.map(a => a.group.connection === group.connection && a.query === typed ? { ...a, group: change(a.group) } : a));
      else setGroups(rows => rows.map(row => row.id === group.id ? change(row) : row));
    };
    const originalQuery = typed, controller = new AbortController(); moreController.current?.abort(); moreController.current = controller; setLoadingMore(group.id);
    try {
      const path = group.path + `&${group.nextPageToken ? `pageToken=${encodeURIComponent(group.nextPageToken)}` : `page=${group.page + 1}`}`;
      const result = await api<{ items: MediaItem[]; hasMore?: boolean; nextPageToken?: string | null }>(path, undefined, undefined, controller.signal);
      if (currentQuery.current !== originalQuery || controller.signal.aborted) return;
      update(row => ({ ...row, ...result, items: [...row.items, ...result.items], page: group.page + 1, error: undefined }));
    } catch (e) {
      if (controller.signal.aborted || currentQuery.current !== originalQuery) return;
      update(row => ({ ...row, error: errorMessage(e) }));
    } finally { if (!controller.signal.aborted && currentQuery.current === originalQuery) setLoadingMore(null); }
  };

  const behind = asked !== typed;
  const ordered = connections.flatMap((c): SearchGroup[] => {
    if (answersAtOnce(c)) return [settledGroup(answers, c, typed) || likelyGroup(answers, c, typed) || []].flat();
    const own = groups.filter(g => g.connection.id === c.id);
    return behind ? own.map(g => ({ ...g, hasMore: false, nextPageToken: null, items: c.type === 'youtube' ? g.items : g.items.filter(item => titleMatches(item, typed)) })) : own;
  });
  const waiting = connections.some(c => answersAtOnce(c) ? !settledGroup(answers, c, typed) : behind || pending.includes(c.id));
  const visible = ordered.flatMap(group => filterYouTubeItems(group.items, hideYouTubeShorts, connections, library.progress));
  const hiddenShorts = hideYouTubeShorts && ordered.some(g => g.items.length) && ordered.every(g => !filterYouTubeItems(g.items, true, connections, library.progress).length);
  const buckets = searchBuckets(visible, typed, connections);
  const channels = ordered.flatMap(group => (group.channels || []).map(channel => ({ channel, connection: group.connection })));
  const show = (wanted: Filter) => filter === 'all' || filter === wanted;
  const merged = mergeDuplicates([...(buckets.top ? [buckets.top] : []), ...buckets.titles]);
  const mergedTop = buckets.top ? merged[0] : undefined, mergedTitles = buckets.top ? merged.slice(1) : merged;
  const titles = mergedTitles.filter(item => filter === 'all' || (filter === 'movies' ? itemKind(item) === 'movie' : filter === 'series' ? itemKind(item) === 'show' : false));
  const top = mergedTop && (filter === 'all' || filter === 'movies' && itemKind(mergedTop) === 'movie' || filter === 'series' && itemKind(mergedTop) === 'show') ? mergedTop : undefined;
  const nothing = !top && !titles.length && !(show('live') && buckets.live.length) && !(show('youtube') && (buckets.videos.length || channels.length)) && !(filter === 'all' && buckets.other.length);

  const pick = (item: MediaItem) => { const go = item.type === 'live' || item.type === 'episode' || !actions.onDetails ? actions.onOpen : actions.onDetails; onClose(); go(item); };
  const kindLabel = (item: MediaItem) => item.type === 'live' ? 'Live channel' : item.type === 'episode' ? item.subtitle || 'Episode' : item.type === 'series' || item.type === 'folder' ? 'Series' : item.source === 'YouTube' || item.publishedAt ? 'YouTube' : 'Movie';
  const row = (item: MediaItem, wide: boolean | 'logo' = false, meta?: string) => <button type="button" role="option" aria-selected="false" className="du-qs-row" key={itemKey(item)} disabled={item.unavailable} onClick={() => pick(item)}>
    <span className={`du-qs-thumb${wide ? ' wide' : ''}${wide === 'logo' ? ' logo' : ''}`} aria-hidden="true">{(wide === true ? item.backdrop || item.poster : item.poster || item.backdrop) ? <img src={wide === true ? item.backdrop || item.poster : item.poster || item.backdrop} alt="" loading="lazy" decoding="async" onLoad={wide === 'logo' ? event => tintTile(event.currentTarget) : undefined} /> : null}</span>
    <span className="du-qs-text"><span className="du-qs-title">{item.title}</span><span className="du-qs-meta">{meta ?? [kindLabel(item), item.year, item.source].filter(Boolean).join(' · ')}</span></span>
  </button>;
  const group = (id: string, title: string, children: ReactNode) => <div role="group" aria-labelledby={id} className="du-qs-group"><h2 id={id} className="du-qs-head">{title}</h2>{children}</div>;
  const onListKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=option]:not(:disabled)')];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'ArrowDown' ? rows[Math.min(rows.length - 1, at + 1)] : at <= 0 ? null : rows[at - 1];
    event.preventDefault(); if (next) next.focus(); else inputRef?.current?.focus();
  };
  return createPortal(<div className="tp du-qs" onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); onClose(); } }}>
    <button type="button" className="du-qs-scrim" aria-label="Close search" tabIndex={-1} onClick={onClose} />
    <div role="dialog" aria-modal="true" aria-label="Search" className="du-qs-panel">
      <div className="du-qs-field" role="search">
        <SearchIcon aria-hidden="true" />
        <input ref={inputRef} autoFocus type="search" role="combobox" aria-expanded={!!typed} aria-controls="du-qs-list" aria-autocomplete="list" value={text} onChange={event => change(event.target.value)}
          placeholder="Search movies, series, channels and YouTube" aria-label="Search everything" enterKeyHint="search" autoComplete="off" spellCheck={false}
          onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); document.querySelector<HTMLButtonElement>('#du-qs-list [role=option]:not(:disabled)')?.focus(); } }} />
        {text && <button type="button" className="du-qs-clear" aria-label="Clear search" onClick={() => { change(''); inputRef?.current?.focus(); }}><X aria-hidden="true" /></button>}
        <button type="button" className="du-qs-esc" aria-label="Close search" onClick={onClose}>Esc</button>
      </div>
      {typed && <div className="du-qs-chips" role="group" aria-label="Filter results">{filters.map(f => <button type="button" key={f.id} className="du-qs-chip" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</button>)}</div>}
      <div id="du-qs-list" role="listbox" aria-label="Search results" className="du-qs-list" onKeyDown={onListKey}>
        {!typed ? <p className="du-qs-hint">{connections.length ? 'One search across every connected library, live channel and YouTube. Type a title, a channel or a name.' : 'Connect a source or ask your server owner to share one.'}</p> : <>
          {top && group('du-qs-top', 'Top result', row(top, false))}
          {titles.length > 0 && group('du-qs-titles', 'Movies & series', titles.map(item => row(item)))}
          {show('live') && buckets.live.length > 0 && group('du-qs-live', 'Live channels', buckets.live.map(item => row(item, 'logo', [item.categoryLabel, item.source].filter(Boolean).join(' · ') || 'Live channel')))}
          {show('youtube') && buckets.videos.length > 0 && group('du-qs-yt', 'YouTube', buckets.videos.map(item => row(item, true, [item.subtitle, item.duration ? clock(item.duration) : '', ago(item.publishedAt)].filter(Boolean).join(' · '))))}
          {show('youtube') && channels.length > 0 && group('du-qs-ch', 'YouTube channels', channels.map(({ channel, connection }) => <button type="button" role="option" aria-selected="false" className="du-qs-row" key={`${connection.id}:${channel.id}`} onClick={() => onChannel(connection, channel)}>
            <span className="du-qs-thumb round" aria-hidden="true">{channel.thumbnail ? <img src={channel.thumbnail} alt="" loading="lazy" /> : initials(channel.title)}</span>
            <span className="du-qs-text"><span className="du-qs-title">{channel.title}</span><span className="du-qs-meta">YouTube channel</span></span></button>))}
          {filter === 'all' && buckets.other.length > 0 && group('du-qs-other', 'Videos', buckets.other.map(item => row(item, true, item.source)))}
          {waiting && <div className="du-qs-busy"><Busy label="Searching your connections…" /></div>}
          {!waiting && nothing && <div className="du-qs-empty"><b>No matches for “{typed}”</b><p>{hiddenShorts ? 'Short videos are hidden. Change this in Settings or load more results.' : filter !== 'all' ? 'Try Everything, or another word.' : 'Try another word, or browse a library for its complete collection.'}</p></div>}
          {ordered.map(g => g.error && <p className="du-qs-error" role="status" key={g.id}><b>{g.title}</b> {g.error}</p>)}
          {ordered.some(g => g.hasMore || g.nextPageToken) && <div className="du-qs-more">{ordered.filter(g => g.hasMore || g.nextPageToken).map(g =>
            <Button small key={g.id} disabled={loadingMore === g.id} onClick={() => void more(g)}>{loadingMore === g.id ? 'Loading…' : `More from ${g.title}`}</Button>)}</div>}
        </>}
      </div>
      <div className="du-qs-foot"><span>Arrow keys to move, Enter to open</span><span>Press / anywhere to search</span></div>
    </div>
  </div>, document.body);
}
