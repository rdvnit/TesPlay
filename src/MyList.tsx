import './mylist.css';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button, SegmentedControl } from './design/ui';
import { ItemActions, LibraryTile, useLongPress } from './LibraryTile';
import type { TileActions } from './LibraryTile';
import { artTitle, episodeCaption, episodeLabel } from './home-rows';
import { historyByDay, progressState, splitByKind } from './library-rows';
import { itemKey } from './types';
import type { Connection, Library, MediaItem } from './types';

const PAGE = 20;
type Progress = Library['progress'][number];

function Section({ id, title, count, link, grid, children }: { id: string; title: string; count?: string; link?: ReactNode; grid: string; children: ReactNode }) {
  return <section className="tp-row" aria-labelledby={id}>
    <div className="tp-rowhead"><h2 id={id}>{title}</h2>{count && <span className="lib-count">{count}</span>}{link}</div>
    <div className={`tp-grid ${grid}`}>{children}</div>
  </section>;
}

function HistoryRow({ entry, actions }: { entry: Progress; actions: TileActions }) {
  const [menu, setMenu] = useState(false);
  const press = useLongPress(() => setMenu(true));
  const item = entry.item, state = progressState(entry), percent = entry.duration > 0 ? Math.min(100, entry.seconds / entry.duration * 100) : 0;
  const title = item.type === 'episode' && item.subtitle ? `${item.subtitle} · ${episodeLabel(item) || item.title}` : item.title;
  const time = new Date(entry.updatedAt);
  const meta = [item.source, item.type === 'episode' && item.subtitle ? item.title : item.subtitle, !Number.isNaN(time.getTime()) && `watched at ${time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`].filter(Boolean).join(' · ');
  const art = item.backdrop || item.poster;
  return <>
    <button type="button" className="ml-li" {...press} disabled={item.unavailable} onClick={() => actions.onOpen(item)} aria-label={`${state === 'Watched' || !state ? 'Play' : 'Resume'} ${title}`}>
      <span className={`ml-th${item.type === 'live' ? ' logo' : ''}`}>{art && <img src={art} alt="" loading="lazy" />}</span>
      <span className="ml-txt"><b>{title}</b><span>{meta}</span></span>
      {state && <span className="ml-state"><span>{state}</span><i><b style={{ width: `${percent}%` }} /></i></span>}
    </button>
    {menu && <ItemActions item={item} actions={actions} onClose={() => setMenu(false)} />}
  </>;
}

export default function MyList({ view, library, connections, signedIn, actions, onNavigate, onReload, onSignIn }: {
  view: 'list' | 'history'; library: Library; connections: Connection[]; signedIn: boolean; actions: TileActions;
  onNavigate: (view: 'list' | 'history' | 'home' | 'live') => void; onReload: () => void; onSignIn: () => void;
}) {
  const [limit, setLimit] = useState(PAGE);
  const progress = new Map(library.progress.map(p => [itemKey(p.item), p.duration > 0 ? p.seconds / p.duration * 100 : undefined]));
  const groups = splitByKind(library.favorites, connections);
  const watchlist = library.plexWatchlist || [];
  const total = new Set([...library.favorites, ...watchlist].map(itemKey)).size;
  const saved = (items: MediaItem[]) => `${items.length} saved`;
  const notes = library.plexNotes?.map(note => <div className="tp-note" role="status" key={note}><p>{note}</p></div>);
  const poster = (item: MediaItem) => <LibraryTile key={itemKey(item)} item={item} actions={actions} format="poster" src={item.poster} heading={artTitle(item)}
    caption={episodeCaption(item) || [item.unavailable ? 'Not on your Plex server' : item.genres?.[0] || item.year, item.source].filter(Boolean).join(' · ')} />;
  const wide = (item: MediaItem, art = true) => <LibraryTile key={itemKey(item)} item={item} actions={actions} src={item.backdrop || item.poster} art={art ? item.subtitle && item.type === 'episode' ? item.subtitle : item.title : undefined}
    heading={art ? undefined : item.title} caption={[item.type === 'episode' ? episodeLabel(item) || item.title : item.year, item.subtitle && item.type !== 'episode' ? item.subtitle : item.source].filter(Boolean).join(' · ')} progress={progress.get(itemKey(item))} />;

  const tabs = <SegmentedControl label="View" className="ml-seg" value={view} options={[{ value: 'list', label: 'My List' }, { value: 'history', label: 'History' }]} onChange={onNavigate} />;
  if (view === 'history') {
    const days = historyByDay(library.progress, limit), shown = Math.min(limit, library.progress.length);
    return <div className="tp tp-page ml-page">
      <div className="lib-pagehead"><h1>History</h1>{tabs}</div>
      {notes}
      <section className="tp-row" aria-labelledby="ml-hist">
        <div className="tp-rowhead"><h2 id="ml-hist">Watched</h2><span className="lib-count" aria-live="polite">{shown < library.progress.length ? `${shown} of ` : ''}{library.progress.length} {library.progress.length === 1 ? 'title' : 'titles'}</span>
          {signedIn && <button type="button" className="link" onClick={onReload}><RefreshCw aria-hidden="true" className="ml-refresh" />Refresh Plex history</button>}</div>
        {days.length ? <div className="ml-groups" id="ml-history">
          {days.map(day => <div key={day.label}><h3 className="ml-day">{day.label}</h3><div className="tp-list">{day.entries.map(entry => <HistoryRow key={itemKey(entry.item)} entry={entry} actions={actions} />)}</div></div>)}
          {shown < library.progress.length && <Button small className="ml-showmore" aria-controls="ml-history" onClick={() => setLimit(value => value + PAGE)}>Show {Math.min(PAGE, library.progress.length - shown)} more</Button>}
        </div> : <div className="lib-empty"><h2>{signedIn ? 'Nothing watched yet' : 'Sign in to keep your history'}</h2><p>Titles appear here when you start watching. TesPlay saves your place.</p>
          <Button variant="primary" onClick={signedIn ? () => onNavigate('home') : onSignIn}>{signedIn ? 'Find something to watch' : 'Sign in'}</Button></div>}
      </section>
    </div>;
  }
  return <div className="tp tp-page ml-page">
    <div className="lib-pagehead"><h1>My List</h1>{tabs}</div>
    {notes}
    {groups.movie.length > 0 && <Section id="ml-movies" title="Movies" count={saved(groups.movie)} grid="c8">{groups.movie.map(poster)}</Section>}
    {groups.show.length > 0 && <Section id="ml-shows" title="Shows" count={saved(groups.show)} grid="c4">{groups.show.map(item => wide(item))}</Section>}
    {groups.live.length > 0 && <Section id="ml-live" title="Live Channels" count={saved(groups.live)} grid="c6" link={<button type="button" className="link" onClick={() => onNavigate('live')}>TV guide</button>}>
      {groups.live.map(item => <LibraryTile key={itemKey(item)} item={item} actions={actions} format="logo" src={item.poster} heading={item.title} caption={item.categoryLabel || item.source} />)}
    </Section>}
    {groups.youtube.length > 0 && <Section id="ml-youtube" title="YouTube" count={saved(groups.youtube)} grid="c4">{groups.youtube.map(item => wide(item, false))}</Section>}
    {groups.other.length > 0 && <Section id="ml-other" title="Videos" count={saved(groups.other)} grid="c4">{groups.other.map(item => wide(item, false))}</Section>}
    {watchlist.length > 0 && <Section id="ml-plex" title="Plex Watchlist" count={`${watchlist.length} on Plex`} grid="c8">{watchlist.map(poster)}</Section>}
    {!total && <div className="lib-empty"><h2>Nothing saved yet</h2><p>Long-press a title, or tap the bookmark on its details page, to save it here.{!signedIn && ' Sign in to save your list.'}</p>
      <Button variant="primary" onClick={() => onNavigate('home')}>Find something to watch</Button></div>}
    {!library.favorites.length && watchlist.length > 0 && <p className="tp-foot">Use the bookmark on a title to save it to your TesPlay list too.</p>}
  </div>;
}
