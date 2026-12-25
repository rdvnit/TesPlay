import './home.css';
import { Fragment, memo, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { stageHeroAdvance } from './design/motion';
import { mergeDuplicates } from './duplicates';
import { WatchNow } from './WatchNow';
import type { ReactNode } from 'react';
import { ArrowUpRight, Bookmark, Check, Info, Play, Plus, SlidersHorizontal } from 'lucide-react';
import { api } from './api';
import { Busy, Card, Empty, RefreshButton, cardFormat } from './components';
import ConnectorLogo from './ConnectorLogo';
import { services } from './catalog';
import { itemKey } from './types';
import type { Connection, Library, MediaItem } from './types';
import { bundleIptvHomeShelves, clearSavedHomePreviews, homeFeatures, keepHomePreview, loadHomeConnection, mergeHomeResult, onlyLibraryNames, readHomePreview, writeHomePreview } from './home-library';
import type { HomeCatalog, HomeResult, HomeShelf } from './home-library';
import { filterLibraryForYouTubeVisibility, filterYouTubeItems, filterYouTubeShelves } from './youtube-visibility';
import { artTitle, continueWatching, episodeCaption, freeTvItems, heroCopy, libraryShelves, liveNow, recentlyAdded, timeLeft } from './home-rows';
import { Button, MediaTile, RatingChips, RoundButton, Thumb, TitleArt } from './design/ui';
import { orderRows, readHomeLayout, writeHomeLayout } from './home-layout';
import HomeCustomize from './HomeCustomize';
import type { HomeRowChoice } from './HomeCustomize';

const HERO_INTERVAL = 9350;

type HomeView = 'connections' | 'movies' | 'apps' | 'list' | 'live';
const localStore = () => { try { return localStorage; } catch { return undefined; } };
const opensDetails = (item: MediaItem) => ['movie', 'series', 'episode', 'video'].includes(item.type) || item.type === 'folder' && !!item.seriesId;
const starScore = (item: MediaItem) => item.ratings?.find(r => !r.value.endsWith('%'))?.value;
const isYouTube = (item: MediaItem) => item.providerType === 'youtube' || item.source === 'YouTube';

function Row({ id, title, link, children, columns }: { id: string; title: string; link?: ReactNode; children: ReactNode; columns?: 'c5' | 'c6' | 'c8' }) {
  return <section className="tp-row" aria-labelledby={id}>
    <div className="tp-rowhead"><h2 id={id}>{title}</h2>{link}</div>
    <div className={`tp-rail${columns ? ` ${columns}` : ''}`}>{children}</div>
  </section>;
}
const RowLink = ({ label, onClick }: { label: string; onClick: () => void }) => <button type="button" className="link" onClick={onClick}>{label}</button>;

export default memo(function Home({ cacheIdentity, keepPreview, connections, library: rawLibrary, hideYouTubeShorts = false, signedIn, query, connectionsReady, connectionsError, onReloadConnections, canManage, customize, onCustomize, onOpen, onFavorite, onDetails, onBrowse, onConnect, onNavigate, onUnavailable }: {
  cacheIdentity:string; keepPreview: boolean; connections: Connection[]; library: Library; hideYouTubeShorts?: boolean; signedIn: boolean; query: string; connectionsReady: boolean; connectionsError: string; onReloadConnections: () => Promise<void>; canManage: boolean;
  customize: boolean; onCustomize: () => void;
  onOpen: (item: MediaItem) => void; onFavorite: (item: MediaItem) => void; onDetails: (item: MediaItem) => void;
  onBrowse: (c: Connection, parent?: MediaItem, kind?: string, channel?: {id:string;title:string}, category?:string) => void; onConnect: (type?: string) => void;
  onNavigate: (view: HomeView) => void; onUnavailable: () => void;
}) {
  const library = useMemo(() => filterLibraryForYouTubeVisibility(rawLibrary, hideYouTubeShorts, connections), [rawLibrary, hideYouTubeShorts, connections]);
  const connected = signedIn && connections.length > 0;
  const readSaved = () => {
    const shown: Record<string, HomeResult> = {}, current = new Set<string>();
    for (const c of connections) try {
      const value = readHomePreview(cacheIdentity, c, library.stars || [], sessionStorage);
      if (value && !value.incomplete) current.add(c.id);
      const saved = value || (keepPreview ? readHomePreview(cacheIdentity, c, library.stars || [], keepHomePreview(cacheIdentity, localStorage)) : undefined);
      if (saved) shown[c.id] = saved;
    } catch {}
    return { shown, current };
  };
  const [first] = useState(() => connected ? readSaved() : null), firstSaved = useRef(first);
  const [results, setResults] = useState<Record<string, HomeResult>>(first?.shown || {});
  const [pending, setPending] = useState<string[]>(() => first ? connections.filter(c => !first.current.has(c.id)).map(c => c.id) : []), [refresh, setRefresh] = useState(0), [heroIndex, setHeroIndex] = useState(0), [heroPaused,setHeroPaused]=useState(false);
  const [latest, setLatest] = useState<MediaItem[]>([]);
  const lastRefresh=useRef(refresh);
  const [layout, setLayout] = useState(() => readHomeLayout(cacheIdentity, localStore())), [customizing, setCustomizing] = useState(false);
  useEffect(() => { if (customize) { setCustomizing(true); onCustomize(); } }, [customize, onCustomize]);
  useEffect(() => { const reload = () => setRefresh(value => value + 1); window.addEventListener('tesplay:refresh-home', reload); return () => window.removeEventListener('tesplay:refresh-home', reload); }, []);
  const starredChannelsKey=(library.stars||[]).map(s=>`${s.connectionId}:${s.id}`).join(',');
  useEffect(() => {
    if (signedIn && !keepPreview) try { clearSavedHomePreviews(localStorage); } catch { return; }
  }, [signedIn, keepPreview]);
  const added = connections.filter(c => !c.builtIn).length;
  useEffect(() => {
    const controller = new AbortController();
    if (!connected) { setResults({}); setPending([]); return () => controller.abort(); }
    const force=refresh!==lastRefresh.current;lastRefresh.current=refresh;
    const { shown, current } = firstSaved.current || readSaved();
    const requested=connections.filter(c=>force||!current.has(c.id));
    if (!firstSaved.current) {
      setResults(previous => Object.fromEntries(connections.filter(c => shown[c.id]||force&&previous[c.id]).map(c => [c.id, shown[c.id]||previous[c.id]])));
      setPending(requested.map(c => c.id));
    }
    firstSaved.current = null;
    const retries: number[] = [];
    const load = (c: Connection, attempt = 1): void => void loadHomeConnection(c, (path, signal) => api<HomeCatalog>(path, undefined, undefined, signal), controller.signal, library.stars || [], force)
      .then(result => { if (!controller.signal.aborted) setResults(previous => {
        const merged=mergeHomeResult(previous[c.id],result);
        try{writeHomePreview(cacheIdentity,c,library.stars||[],merged,sessionStorage);if(keepPreview)writeHomePreview(cacheIdentity,c,library.stars||[],merged,keepHomePreview(cacheIdentity,localStorage));}catch{}
        return JSON.stringify(previous[c.id]) === JSON.stringify(merged) ? previous : { ...previous, [c.id]: merged };
      });
        if (!controller.signal.aborted && attempt < 3 && onlyLibraryNames(result)) retries.push(window.setTimeout(() => load(c, attempt + 1), attempt * 20_000));
      })
      .finally(() => { if (!controller.signal.aborted) setPending(previous => previous.filter(id => id !== c.id)); })
      .catch(() => {});
    for (const c of requested) load(c);
    return () => { controller.abort(); retries.forEach(timer => window.clearTimeout(timer)); };
  }, [cacheIdentity, connected, connections, refresh, starredChannelsKey]);
  const youtube = connections.find(c => c.type === 'youtube' && !c.shared && c.configured && c.authMode === 'oauth' && c.oauthAuthorized);
  useEffect(() => {
    if (!signedIn || !youtube) { setLatest([]); return; }
    const controller = new AbortController();
    void api<{ items: MediaItem[] }>(`/youtube/${encodeURIComponent(youtube.id)}/latest`, undefined, undefined, controller.signal)
      .then(r => { if (!controller.signal.aborted) setLatest(r.items); })
      .catch(() => { if (!controller.signal.aborted) setLatest([]); });
    return () => controller.abort();
  }, [signedIn, youtube?.id, refresh]);
  const visibleResults = useMemo(() => Object.fromEntries(Object.entries(results).map(([id, result]) => [id, {
    ...result, shelves: filterYouTubeShelves(result.shelves, hideYouTubeShorts, connections, rawLibrary.progress),
  }])), [results, hideYouTubeShorts, connections, rawLibrary.progress]);
  const shelves = useMemo(() => bundleIptvHomeShelves(connections.flatMap(c => visibleResults[c.id]?.shelves || []),connections), [connections, visibleResults]);
  const featured = useMemo(() => connected ? homeFeatures(shelves) : [], [connected, shelves]);
  useEffect(()=>{if(featured.length<2||heroPaused||query||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return;const timer=window.setInterval(()=>{if(document.visibilityState==='visible')setHeroIndex(index=>(index+1)%featured.length);},HERO_INTERVAL);return()=>window.clearInterval(timer);},[featured.length,heroPaused,query]);
  const hero = featured[heroIndex % Math.max(1, featured.length)];
  const heroArt = hero ? hero.backdrop || hero.poster : undefined;
  const heroRef = useRef<HTMLElement>(null), shownHero = useRef(hero && itemKey(hero));
  const [heroArts, setHeroArts] = useState<string[]>(heroArt ? [heroArt] : []);
  if (heroArt && heroArts[heroArts.length - 1] !== heroArt) setHeroArts([...heroArts.slice(-1), heroArt]);
  useLayoutEffect(() => {
    const key = hero && itemKey(hero);
    if (key === shownHero.current) return;
    shownHero.current = key;
    if (heroRef.current) stageHeroAdvance(heroRef.current);
  }, [hero]);
  useEffect(() => { if (heroArts.length < 2) return; const timer = window.setTimeout(() => setHeroArts(arts => arts.slice(-1)), 600); return () => window.clearTimeout(timer); }, [heroArts]);
  const favorites = useMemo(() => new Set([...library.favorites,...(library.queue||[])].map(itemKey)), [library]);
  const progressEntries = useMemo(() => new Map(library.progress.map(p => [itemKey(p.item), p])), [library]);
  const progress = useMemo(() => new Map(library.progress.map(p => [itemKey(p.item), p.duration ? p.seconds / p.duration * 100 : 0])), [library]);
  const subscriptions = useMemo(() => filterYouTubeItems(latest, hideYouTubeShorts, connections, rawLibrary.progress).slice(0, 12), [latest, hideYouTubeShorts, connections, rawLibrary.progress]);
  const currentHeroIndex = featured.length ? heroIndex % featured.length : 0;
  const tap = (item: MediaItem) => opensDetails(item) ? onDetails(item) : onOpen(item);
  const { rowNodes, rowChoices } = useMemo(() => {
    const continuing = continueWatching(library.progress);
    const live = connected ? liveNow(library, connections) : [];
    const recent = connected ? mergeDuplicates(recentlyAdded(shelves)) : [];
    const freeTv = connected ? freeTvItems(shelves, connections) : [];
    const otherShelves = connected ? libraryShelves(shelves, connections) : [];
    const viewAll = (shelf: HomeShelf) => { const c = connections.find(c => c.id === shelf.connectionId); if (c) onBrowse(c, shelf.parent, shelf.kind, shelf.channel, shelf.category); };
    const withInfo = (item: MediaItem, node: ReactNode) => opensDetails(item) ? <div className="lib-tile" key={itemKey(item)}>{node}<button type="button" className="lib-info" aria-label={`Details for ${item.title}`} title="Details" onClick={() => onDetails(item)}><Info aria-hidden="true" /></button></div> : node;
    const tile = (item: MediaItem) => {
      const format = cardFormat(item);
      return withInfo(item, <MediaTile key={itemKey(item)} title={item.title} heading={artTitle(item)} caption={episodeCaption(item) || [item.year, item.categoryLabel || item.source].filter(Boolean).join(' · ')}
        src={format === 'thumbnail' ? item.backdrop || item.poster : item.poster} format={format === 'thumbnail' ? 'landscape' : format}
        progress={format === 'thumbnail' ? progress.get(itemKey(item)) || undefined : undefined} star={format === 'poster' ? starScore(item) : undefined}
        disabled={item.unavailable} onClick={() => tap(item)} label={`${opensDetails(item) ? 'Details for' : item.type === 'folder' ? 'Browse' : 'Play'} ${item.title}`} />);
    };
    const columnsFor = (items: MediaItem[]) => ({ poster: 'c8', logo: 'c6', thumbnail: undefined } as const)[cardFormat(items[0])];
    const rowNodes: Record<string, ReactNode> = {
      continue: continuing.length > 0 && <Row id="home-continue" title="Continue Watching">
          {continuing.map(entry => {
            const item = entry.item, art = ['movie', 'episode', 'series'].includes(item.type);
            const info = opensDetails(item);
            return <div className={`tp-cw-cell${info ? ' has-info' : ''}`} key={itemKey(item)}><button type="button" className="tp-card tp-cw" onClick={() => onOpen(item)} aria-label={`Resume ${item.title}, ${timeLeft(entry)}`}>
              <span className="tp-cw-box">
                <Thumb src={item.backdrop || item.poster} fallback={item.backdrop ? item.poster : undefined} title={item.title} art={art ? artTitle(item) : undefined} logoFor={item} />
                <span className="tp-cw-strip" aria-hidden="true"><Play fill="currentColor" /><span className="tp-bar"><i style={{ width: `${Math.min(100, Math.max(0, entry.seconds / entry.duration * 100))}%` }} /></span><span className="tp-cw-time">{timeLeft(entry, !info)}</span></span>
              </span>
              {!art && <span className="tp-cardtext"><b>{item.title}</b></span>}
            </button>
            {info && <button type="button" className="tp-cw-info" aria-label={`Details for ${item.title}`} title="Details" onClick={() => onDetails(item)}><Info aria-hidden="true" /></button>}</div>;
          })}
        </Row>,
      live: live.length > 0 && <section className="tp-row" aria-labelledby="home-live">
          <div className="tp-rowhead"><h2 id="home-live">Watch Now</h2><RowLink label="TV guide" onClick={() => onNavigate('live')} /></div>
          <WatchNow items={live} onOpen={onOpen} />
        </section>,
      recent: recent.length > 0 && <Row id="home-recent" title="Recently Added" columns="c8" link={<RowLink label="Movies" onClick={() => onNavigate('movies')} />}>
          {recent.map(item => withInfo(item, <MediaTile key={itemKey(item)} title={item.title} heading={item.title} caption={[item.genres?.[0] || (item.type === 'series' ? 'Series' : item.year), item.source].filter(Boolean).join(' · ')}
            src={item.poster} format="poster" star={starScore(item)} onClick={() => onDetails(item)} label={`Details for ${item.title}`} />))}
        </Row>,
      subscriptions: subscriptions.length > 0 && <Row id="home-youtube" title="New from Your Subscriptions" link={<RowLink label="YouTube" onClick={() => onNavigate('apps')} />}>
          {subscriptions.map(item => withInfo(item, <MediaTile key={itemKey(item)} title={item.title} heading={item.title} caption={[item.subtitle, item.publishedAt && new Date(item.publishedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })].filter(Boolean).join(' · ')}
            src={item.poster} topRight={item.duration ? <span className="tp-pill-time">{clock(item.duration)}</span> : undefined} onClick={() => onOpen(item)} label={`Play ${item.title}`} />))}
        </Row>,
      freetv: freeTv.length > 0 && <Row id="home-freetv" title="Free TV" columns="c6" link={<span className="sub tp-rowhint">Broadcasters’ own 24/7 streams</span>}>
          {freeTv.map(item => <MediaTile key={itemKey(item)} title={item.title} heading={item.title} caption={item.category} src={item.poster} format="logo" onClick={() => onOpen(item)} label={`Watch ${item.title}`} />)}
        </Row>,
      ...Object.fromEntries(otherShelves.map(shelf => ['shelf:' + shelf.id, <Row key={shelf.id} id={`home-shelf-${shelf.id}`} title={shelf.title} columns={columnsFor(shelf.items)} link={<RowLink label="View all" onClick={() => viewAll(shelf)} />}>
          {shelf.items.map(tile)}
        </Row>])),
      list: library.favorites.length > 0 && <Row id="home-list" title="My List" columns={columnsFor(library.favorites)} link={<RowLink label="View all" onClick={() => onNavigate('list')} />}>
          {library.favorites.map(tile)}
        </Row>,
    };
    const rowChoices: HomeRowChoice[] = [
      { id: 'continue', title: 'Continue Watching', description: 'What you started on any source' },
      { id: 'live', title: 'Live Now', description: 'The channels you watch most, then the ones you saved' },
      { id: 'recent', title: 'Recently Added', description: 'New movies and series in your libraries' },
      { id: 'subscriptions', title: 'New from Your Subscriptions', description: 'Latest videos from YouTube channels you follow' },
      { id: 'freetv', title: 'Free TV', description: 'Broadcasters’ own 24/7 streams' },
      ...otherShelves.map(shelf => ({ id: 'shelf:' + shelf.id, title: shelf.title, description: connections.find(c => c.id === shelf.connectionId)?.name || 'From your sources' })),
      { id: 'list', title: 'My List', description: 'Titles you saved' },
    ];
    return { rowNodes, rowChoices };
  }, [library, progress, connections, connected, shelves, subscriptions]);

  const complete = useDeferredValue(true, false);
  const rowsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!rowsRef.current) return;
    const near = new IntersectionObserver(entries => {
      for (const { isIntersecting, target } of entries) if (isIntersecting) {
        near.unobserve(target);
        for (const img of [...target.querySelectorAll('img')].slice(0, 10)) img.loading = 'eager';
      }
    }, { rootMargin: '1250px 0px' });
    const timer = window.setTimeout(() => rowsRef.current?.querySelectorAll('.tp-rail, .wn-grid').forEach(rail => near.observe(rail)), 1000);
    return () => { clearTimeout(timer); near.disconnect(); };
  }, [rowNodes, layout, query, complete]);

  if (signedIn && (!connectionsReady || (connectionsError && !connections.length))) return <section className="tp tp-home tp-page tp-home-intro">
    <span className="eyebrow">Your library</span><h1>Your collection, together</h1>
    {connectionsError ? <div className="tp-note" role="alert"><div><b>Your connections could not load</b><p>{connectionsError}</p></div><Button small onClick={() => void onReloadConnections().catch(() => {})}>Try again</Button></div> : <Busy label="Loading your connections…" />}
  </section>;
  const searchItems = query ? [...new Map([...(connected ? shelves.flatMap(s => s.items) : []), ...library.favorites, ...library.progress.map(p => p.item)].map(i => [itemKey(i), i])).values()]
    .filter(i => `${i.title} ${i.categoryLabel || ''} ${i.source} ${i.subtitle || ''}`.toLowerCase().includes(query.toLowerCase())) : [];
  if (query) return <section className="page-section">
    <div className="page-heading"><div><span className="eyebrow">Your library</span><h1>Results for “{query}”</h1><p>Search within a connected library for its complete collection</p></div></div>
    {pending.length > 0 && <Busy label="Loading your connected libraries…" />}
    {searchItems.length ? <div className="catalog-grid">{searchItems.map(item => <Card key={itemKey(item)} item={item} onOpen={onOpen} onFavorite={onFavorite} saved={favorites.has(itemKey(item))} progress={progress.get(itemKey(item))} />)}</div> : !pending.length && <Empty title="No matches in your home collection">Browse a connected library to search all its titles.</Empty>}
  </section>;

  const copy = hero && heroCopy(hero);
  const heroSaved = hero && favorites.has(itemKey(hero));
  const heroProgress = hero && progressEntries.get(itemKey(hero));
  const resume = hero && (heroProgress ? heroProgress.seconds > 5 && heroProgress.duration > 0 && heroProgress.seconds / heroProgress.duration < 0.97 : (hero.resumeSeconds || 0) > 0 && !hero.watched);
  return <div className="tp tp-home">
    {hero && copy ? <section ref={heroRef} className="tp-hero" aria-roledescription="carousel" aria-label="Featured from your libraries"
      onPointerEnter={() => setHeroPaused(true)} onPointerLeave={() => setHeroPaused(false)}
      onFocusCapture={() => setHeroPaused(true)} onBlurCapture={e => { if (!e.currentTarget.contains(e.relatedTarget)) setHeroPaused(false); }}>
      {heroArt && heroArts.map(src => <img key={src} className={src === heroArt ? 'hero-art' : undefined} src={src} alt="" fetchPriority="high" />)}
      <div className="fade-t" /><div className="fade-l" /><div className="fade-b" />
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
          <Button variant="primary" onClick={() => onOpen(hero)}><Play fill="currentColor" aria-hidden="true" />{resume ? 'Resume' : 'Play'}</Button>
          {opensDetails(hero) && <Button overArt onClick={() => onDetails(hero)}><Info aria-hidden="true" />More info</Button>}
          <RoundButton overArt label={`${heroSaved ? 'Remove from' : 'Add to'} ${isYouTube(hero) ? 'Watch playlist' : 'My List'}`} aria-pressed={heroSaved} onClick={() => onFavorite(hero)}><Bookmark fill={heroSaved ? 'currentColor' : 'none'} aria-hidden="true" /></RoundButton>
        </div>
      </div>
      {copy.credits.length > 0 && <div className="tp-credits">{copy.credits.map(c => <div key={c.label}>{c.label} <b>{c.names}</b></div>)}</div>}
      {featured.length > 1 && <div className="tp-dots" role="group" aria-label="Featured titles">
        {featured.map((item, index) => <button type="button" key={itemKey(item)} aria-label={`Show ${item.title}`} aria-current={currentHeroIndex === index} onClick={() => setHeroIndex(index)}><span /></button>)}
      </div>}
    </section> : <section className="tp-page tp-home-intro">
      <span className="eyebrow">Your collection, together</span>
      <h1>{added ? 'Your library' : 'Your libraries. One screen.'}</h1>
      {pending.length ? <Busy label="Loading your collection…" /> : <p className="sub">{added ? 'No featured titles yet. Browse a source below.' : canManage ? 'Bring your films, shows and channels into TesPlay. Start with a source below.' : 'Your server owner can share connections with your account.'}</p>}
    </section>}

    <div ref={rowsRef} className="tp-page tp-home-rows">
      {orderRows(rowChoices.map(row => row.id), layout.order).filter(id => !layout.hidden.includes(id) && rowNodes[id]).slice(0, complete ? undefined : 2).map(id => <Fragment key={id}>{rowNodes[id]}</Fragment>)}

      {complete && <>{connected && connections.map(c => {
        const result = visibleResults[c.id], name = c.type === 'youtube' ? 'YouTube' : c.name;
        const empty = !(c.type === 'youtube' && c.shared) && !pending.includes(c.id) && result && !result.issues.length && !result.shelves.some(s => s.items.length);
        if (!result?.issues.length && !empty) return null;
        return <div key={c.id} className="tp-notes">
          {result.issues.map((issue, index) => <div className="tp-note" role="status" key={index}><div><b>{name}</b><p>{issue}</p></div><Button small onClick={() => onBrowse(c)}>Open source</Button></div>)}
          {empty && <div className="tp-note"><div><b>{name}</b><p>{hideYouTubeShorts && results[c.id]?.shelves.some(s => s.items.length) ? 'Short videos are hidden. Change this in Settings or browse another library.' : c.type === 'youtube' ? 'Star subscriptions in YouTube to show their latest uploads here.' : 'No titles in this preview yet.'}</p></div><Button small onClick={() => onBrowse(c)}>Browse library</Button></div>}
        </div>;
      })}
      {!connected && !canManage && <Empty title="No libraries shared yet">Your server owner can share connections with your account.</Empty>}

      <section className="tp-row" aria-labelledby="home-sources">
        <div className="tp-rowhead"><h2 id="home-sources">Your Sources</h2>
          {connected && <RefreshButton label="Refresh home libraries" disabled={pending.length > 0} onRefresh={() => setRefresh(value => value + 1)} />}
          <RowLink label={canManage ? 'Manage connections' : 'Shared connections'} onClick={() => onNavigate('connections')} />
        </div>
        <div className="tp-chips">{services.filter(s => canManage || connections.some(c => c.type === s.id || s.id === 'xtream' && c.type === 'm3u')).map(s => {
          const c = connections.find(c => c.type === s.id || (s.id === 'xtream' && c.type === 'm3u'));
          const state = s.id === 'crunchyroll' ? 'Unavailable' : c ? 'Connected' : s.id === 'youtube' ? 'Browse videos' : 'Connect';
          return <button type="button" key={s.id} className="tp-chip" aria-label={`${s.name}: ${state}`} onClick={() => s.id === 'crunchyroll' ? onUnavailable() : s.id === 'youtube' ? onNavigate('apps') : c ? onBrowse(c) : onConnect(s.id)}>
            <ConnectorLogo type={s.id} />{s.name}{c ? <Check aria-hidden="true" /> : <ArrowUpRight aria-hidden="true" />}
          </button>;
        })}</div>
      </section>
      {canManage && !added && <div className="tp-note"><div><b>Add your first library</b><p>Connect Plex, Jellyfin, Emby, Silo, IPTV, Channels DVR, Google Drive or Stremio.</p></div><Button variant="primary" small onClick={() => onNavigate('connections')}><Plus aria-hidden="true" />Add a source</Button></div>}

      <div className="tp-customize-row"><Button small onClick={() => setCustomizing(true)}><SlidersHorizontal aria-hidden="true" />Customize</Button></div></>}
    </div>
    {customizing && <HomeCustomize rows={rowChoices} layout={layout} onClose={() => setCustomizing(false)}
      onSave={shown => { setLayout(writeHomeLayout(cacheIdentity, shown, rowChoices.map(row => row.id), localStore())); setCustomizing(false); }} />}
  </div>;
});

function clock(seconds: number): string {
  const s = Math.round(seconds), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}
