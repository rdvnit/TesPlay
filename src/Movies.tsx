import './movies.css';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Bookmark, Play, Info } from 'lucide-react';
import { api, errorMessage } from './api';
import { Busy, RefreshButton, cardFormat } from './components';
import { Button, RoundButton, TitleArt, RatingChips } from './design/ui';
import { LibraryTile, opensDetails } from './LibraryTile';
import type { TileActions } from './LibraryTile';
import { invalidateHomePreview } from './home-library';
import { artTitle, heroCopy, recentlyAdded, timeLeft } from './home-rows';
import { genreRows, libraryContinue, libraryFeatures } from './library-rows';
import { librarySources, unifiedShelves } from './library-browser';
import type { LibraryShelf } from './library-browser';
import { bundleIptvShelves, isIptv } from './iptv-library';
import { filterLibraryForYouTubeVisibility, filterYouTubeShelves } from './youtube-visibility';
import { itemKey } from './types';
import { mergeDuplicates } from './duplicates';
import { recall, screenKey, screenWriter } from './screen-cache';
import type { Connection, Library, MediaItem } from './types';

const knownShelves = (mode: string, sources: Connection[]) => Object.fromEntries(sources.flatMap(c => { const rows = recall<LibraryShelf[]>(screenKey(mode, c)); return rows ? [[c.id, rows]] : []; }));
const starScore = (item: MediaItem) => item.ratings?.find(r => !r.value.endsWith('%'))?.value;

function Row({ id, title, link, columns, children }: { id: string; title: string; link?: ReactNode; columns?: string; children: ReactNode }) {
  return <section className="tp-row" aria-labelledby={id}>
    <div className="tp-rowhead"><h2 id={id}>{title}</h2>{link}</div>
    <div className={`tp-rail${columns ? ` ${columns}` : ''}`}>{children}</div>
  </section>;
}

export default function Movies({ mode, connections, library: rawLibrary, hideYouTubeShorts = false, actions, onBrowse, onConnect }: {
  mode: 'movies' | 'series'; connections: Connection[]; library: Library; hideYouTubeShorts?: boolean; actions: TileActions;
  onBrowse: (c: Connection, parent?: MediaItem, kind?: string, category?: string) => void; onConnect: () => void;
}) {
  const library = useMemo(() => filterLibraryForYouTubeVisibility(rawLibrary, hideYouTubeShorts, connections), [rawLibrary, hideYouTubeShorts, connections]);
  const sources = useMemo(() => librarySources(connections), [connections]);
  const [shelves, setShelves] = useState<Record<string, LibraryShelf[]>>(() => knownShelves(mode, sources)), [errors, setErrors] = useState<Record<string, string>>({}), [pending, setPending] = useState<string[]>(() => sources.filter(c => !shelves[c.id]).map(c => c.id));
  const [filter, setFilter] = useState('all'), [refresh, setRefresh] = useState(0), [heroIndex, setHeroIndex] = useState(0);
  const lastRefresh = useRef(refresh);
  useEffect(() => {
    const force = refresh !== lastRefresh.current; lastRefresh.current = refresh;
    const controller = new AbortController(), cache = screenWriter();
    const waiting = sources.filter(c => force || !recall(screenKey(mode, c))).map(c => c.id);
    setErrors(e => Object.keys(e).length ? {} : e); setPending(p => p.join() === waiting.join() ? p : waiting);
    for (const c of sources) void unifiedShelves(c, mode, <T,>(path: string, signal: AbortSignal) => api<T>(path, undefined, undefined, signal), controller.signal, force)
      .then(rows => { if (!controller.signal.aborted) { if (force) invalidateHomePreview(c.id); const kept = cache.keep(screenKey(mode, c), rows); setShelves(s => s[c.id] === kept ? s : { ...s, [c.id]: kept }); } })
      .catch(e => { if (controller.signal.aborted) return; if (cache.refused(screenKey(mode, c), e)) setShelves(({ [c.id]: _, ...s }) => s); setErrors(s => ({ ...s, [c.id]: errorMessage(e) })); })
      .finally(() => { if (!controller.signal.aborted) setPending(p => p.includes(c.id) ? p.filter(id => id !== c.id) : p); });
    return () => controller.abort();
  }, [mode, sources, refresh]);

  const chosen = (c: Connection) => filter === 'all' || filter === 'iptv' && isIptv(c) || filter === c.id;
  const offered = sources.filter(c => pending.includes(c.id) || shelves[c.id]?.some(s => s.items.length));
  const chips = [{ id: 'all', label: 'All' }, ...offered.filter(c => !isIptv(c)).map(c => ({ id: c.id, label: c.name })), ...offered.some(isIptv) ? [{ id: 'iptv', label: 'IPTV' }] : []];
  const visible = filterYouTubeShelves(bundleIptvShelves(sources.filter(chosen).flatMap(c => shelves[c.id] || [])), hideYouTubeShorts, connections, rawLibrary.progress);
  const sourceIds = new Set(sources.filter(chosen).map(c => c.id));
  const continuing = libraryContinue(library.progress, mode, sourceIds);
  const featured = libraryFeatures(visible, mode);
  const recent = mergeDuplicates(recentlyAdded(visible.map(s => ({ ...s, connectionId: s.connection.id }))));
  const genres = genreRows(visible).map(row => ({ ...row, items: mergeDuplicates(row.items) }));
  const saved = (item: MediaItem) => actions.saved?.(item) || false;
  const progress = new Map(library.progress.map(p => [itemKey(p.item), p]));
  const label = mode === 'series' ? 'Series' : 'Movies';

  const hero = featured[heroIndex % Math.max(1, featured.length)], copy = hero && heroCopy(hero);
  const heroProgress = hero && progress.get(itemKey(hero));
  const resume = hero && (heroProgress ? heroProgress.seconds > 5 && heroProgress.duration > 0 && heroProgress.seconds / heroProgress.duration < 0.97 : (hero.resumeSeconds || 0) > 0 && !hero.watched);
  const poster = (item: MediaItem) => <LibraryTile key={itemKey(item)} item={item} actions={actions} format="poster" src={item.poster} heading={item.title} star={starScore(item)}
    caption={[item.genres?.[0] || item.year, item.source].filter(Boolean).join(' · ')} />;
  const tile = (item: MediaItem) => {
    const format = cardFormat(item);
    if (format === 'poster') return poster(item);
    const entry = progress.get(itemKey(item));
    return <LibraryTile key={itemKey(item)} item={item} actions={actions} format={format === 'thumbnail' ? 'landscape' : format} src={format === 'thumbnail' ? item.backdrop || item.poster : item.poster}
      heading={item.title} caption={[item.year, item.categoryLabel || item.source].filter(Boolean).join(' · ')} progress={entry && entry.duration > 0 ? entry.seconds / entry.duration * 100 : undefined} />;
  };
  const columns = (items: MediaItem[]) => ({ poster: 'c8', logo: 'c6', thumbnail: undefined } as const)[cardFormat(items[0])];

  return <div className="tp mv-page">
    {hero && copy ? <section className="tp-hero mv-hero" aria-label={`Featured ${label.toLowerCase()}`}>
      {(hero.backdrop || hero.poster) && <img key={hero.backdrop || hero.poster} src={hero.backdrop || hero.poster} alt="" />}
      <div className="fade-l" /><div className="fade-b" />
      <div className="copy" aria-live="polite">
        <TitleArt title={copy.title} subtitle={copy.subtitle} item={hero} />
        <div className="tp-meta">
          {copy.meta.map((part, index) => <Fragment key={part}>{index > 0 && <span className="dot" aria-hidden="true" />}<span>{part}</span></Fragment>)}
          {copy.tags.map(tag => <span className="tp-tag" key={tag}>{tag}</span>)}
          <span className="dot" aria-hidden="true" /><span>{hero.source}</span>
        </div>
        <RatingChips ratings={hero.ratings} />
        {hero.description && <p>{hero.description}</p>}
        <div className="tp-actions">
          <Button variant="primary" onClick={() => actions.onOpen(hero)}><Play fill="currentColor" aria-hidden="true" />{resume ? 'Resume' : 'Play'}</Button>
          {opensDetails(hero) && <Button overArt onClick={() => actions.onDetails?.(hero)}><Info aria-hidden="true" />More info</Button>}
          {actions.onFavorite && <RoundButton overArt label={`${saved(hero) ? 'Remove from' : 'Add to'} My List`} aria-pressed={saved(hero)} onClick={() => actions.onFavorite!(hero)}><Bookmark fill={saved(hero) ? 'currentColor' : 'none'} aria-hidden="true" /></RoundButton>}
        </div>
      </div>
      {copy.credits.length > 0 && <div className="tp-credits">{copy.credits.map(c => <div key={c.label}>{c.label} <b>{c.names}</b></div>)}</div>}
      {featured.length > 1 && <div className="tp-dots" role="group" aria-label={`Featured ${label.toLowerCase()}`}>
        {featured.map((item, index) => <button type="button" key={itemKey(item)} aria-label={`Show ${item.title}`} aria-current={heroIndex % featured.length === index} onClick={() => setHeroIndex(index)}><span /></button>)}
      </div>}
    </section> : <div className="lib-pagehead tp-page mv-head"><h1>{label}</h1></div>}

    <div className="tp-page mv-rows">
      <div className="mv-bar">
        {chips.length > 2 && <div className="mv-chips" role="group" aria-label="Source">
          {chips.map(chip => <button type="button" key={chip.id} className="tp-chip" aria-pressed={filter === chip.id} onClick={() => { setFilter(chip.id); setHeroIndex(0); }}>{chip.label}</button>)}
        </div>}
        <RefreshButton label={`Refresh ${label.toLowerCase()}`} disabled={pending.length > 0} onRefresh={() => setRefresh(n => n + 1)} />
      </div>
      {continuing.length > 0 && <Row id="mv-continue" title="Continue Watching">
        {continuing.map(entry => <LibraryTile key={itemKey(entry.item)} item={entry.item} actions={actions} src={entry.item.backdrop || entry.item.poster} fallback={entry.item.backdrop ? entry.item.poster : undefined} art={artTitle(entry.item)}
          caption={[entry.item.source, timeLeft(entry)].join(' · ')} progress={entry.seconds / entry.duration * 100} onClick={() => actions.onOpen(entry.item)} label={`Resume ${entry.item.title}`} />)}
      </Row>}
      {recent.length > 0 && <Row id="mv-recent" title="Recently Added" columns="c8">{recent.map(poster)}</Row>}
      {genres.map((row, index) => <Row key={row.genre} id={`mv-genre-${index}`} title={row.genre} columns={columns(row.items)}>{row.items.map(tile)}</Row>)}
      {visible.map(shelf => <Row key={shelf.id} id={`mv-shelf-${shelf.id}`} title={shelf.title} columns={columns(shelf.items)}
        link={<button type="button" className="link" onClick={() => onBrowse(shelf.connection, shelf.parent, shelf.kind, shelf.category)}>View all</button>}>{shelf.items.map(tile)}</Row>)}
      {sources.filter(chosen).map(c => errors[c.id] && <div className="tp-note" role="status" key={c.id}><div><b>{c.name}</b><p>{errors[c.id]}</p></div><Button small onClick={() => onBrowse(c)}>Open source</Button></div>)}
      {pending.length > 0 && <div className="lib-busy"><Busy label="Loading your libraries…" /></div>}
      {!pending.length && !visible.length && <div className="lib-empty"><h2>{hideYouTubeShorts && Object.values(shelves).flat().some(s => s.items.length) ? 'Nothing to show here' : `No ${label.toLowerCase()} yet`}</h2>
        <p>{sources.length ? 'Choose another source, or browse a connection for its complete library.' : 'Connect Plex, Jellyfin, Emby, Silo, IPTV, Channels DVR, Google Drive or Stremio to fill this page.'}</p>
        <Button variant="primary" onClick={onConnect}>Connections</Button></div>}
    </div>
  </div>;
}
