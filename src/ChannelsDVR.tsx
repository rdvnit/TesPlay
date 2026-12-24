import './channels-dvr.css';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Info, Play, Search } from 'lucide-react';
import { api, errorMessage } from './api';
import { Busy, Empty, MediaDetailsContext, RefreshButton } from './components';
import { invalidateHomePreview } from './home-library';
import { itemKey } from './types';
import type { Connection, Library, MediaItem } from './types';
import { Button, RoundButton, SegmentedControl, Thumb } from './design/ui';
import LiveGuide, { LogoTile } from './LiveGuide';
import { clock, dvrProgrammes, guideWindow, onAir, progressAt, recordedWhen, recordingProgress, runtime } from './live-tv';
import type { DvrChannel } from './live-tv';

export type DvrTab = 'now' | 'guide' | 'recordings';
type Recording = MediaItem & { recordedAt?: string };
const PAGE = 40;
const nowSeconds = () => Date.now() / 1000;

const channelItem = (c: Connection, channel: DvrChannel): MediaItem => ({
  id: channel.id, type: 'live', title: `${channel.number} ${channel.name}`, connectionId: c.id, source: c.name, providerType: 'channels', poster: channel.logo, subtitle: channel.hd ? 'HD' : undefined,
});

export default function ChannelsDVR({ connection: c, library, query: globalQuery, initialTab, onOpen }: {
  connection: Connection; library: Library; query: string; initialTab?: DvrTab; onOpen: (item: MediaItem) => void;
}) {
  const live = !c.access || c.access.kinds.includes('live');
  const recorded = !c.access || c.access.kinds.some(kind => kind === 'series' || kind === 'movie');
  const tabs = [...(live ? [{ value: 'now', label: 'On Now' }, { value: 'guide', label: 'Guide' }] : []), ...(recorded ? [{ value: 'recordings', label: 'Recordings' }] : [])] as { value: DvrTab; label: string }[];
  const [tab, setTab] = useState<DvrTab>(() => tabs.find(t => t.value === initialTab)?.value || (recorded ? 'recordings' : 'now'));
  const [now, setNow] = useState(nowSeconds), [refresh, setRefresh] = useState(0);
  const [onNow, setOnNow] = useState<DvrChannel[] | null>(null), [guide, setGuide] = useState<DvrChannel[] | null>(null), [liveError, setLiveError] = useState('');
  const [selected, setSelected] = useState('');
  const [draft, setDraft] = useState(globalQuery), [query, setQuery] = useState(globalQuery);
  const [recordings, setRecordings] = useState<Recording[]>([]), [page, setPage] = useState(0), [hasMore, setHasMore] = useState(false);
  const [busy, setBusy] = useState(false), [recError, setRecError] = useState('');
  const lastRefresh = useRef(refresh), generation = useRef(0), loadingMore = useRef(false);
  const details = useContext(MediaDetailsContext);

  useEffect(() => { const t = setInterval(() => setNow(nowSeconds()), 30_000); return () => clearInterval(t); }, []);
  useEffect(() => { const t = setTimeout(() => setQuery(draft.trim()), 300); return () => clearTimeout(t); }, [draft]);
  useEffect(() => setDraft(globalQuery), [globalQuery]);

  const slot = Math.floor(now / 1800), tick = Math.floor(now / 300);
  useEffect(() => {
    if (!live || tab === 'guide') return;
    const controller = new AbortController();
    setLiveError('');
    void api<{ channels: DvrChannel[] }>(`/channels/${encodeURIComponent(c.id)}/now`, undefined, undefined, controller.signal)
      .then(r => setOnNow(r.channels)).catch(e => { if (!controller.signal.aborted) { setOnNow([]); setLiveError(errorMessage(e)); } });
    return () => controller.abort();
  }, [c.id, live, tab === 'guide', tick, refresh]);
  useEffect(() => {
    if (!live || tab !== 'guide') return;
    const controller = new AbortController();
    setLiveError('');
    void api<{ channels: DvrChannel[] }>(`/channels/${encodeURIComponent(c.id)}/guide?hours=3`, undefined, undefined, controller.signal)
      .then(r => setGuide(r.channels)).catch(e => { if (!controller.signal.aborted) { setGuide([]); setLiveError(errorMessage(e)); } });
    return () => controller.abort();
  }, [c.id, live, tab, slot, refresh]);

  const fetchRecordings = useCallback((next: number, force: boolean) => api<{ items: Recording[]; hasMore?: boolean }>(`/catalog?${new URLSearchParams({
    connectionId: c.id, parentId: 'channels:recordings', page: String(next), limit: String(PAGE), q: query, ...(force ? { refresh: '1' } : {}),
  })}`), [c.id, query]);
  useEffect(() => {
    if (!recorded) return;
    const run = ++generation.current, force = refresh !== lastRefresh.current; lastRefresh.current = refresh;
    setBusy(true); setRecError(''); setRecordings([]); setPage(0); setHasMore(false); loadingMore.current = false;
    void fetchRecordings(1, force).then(r => {
      if (run !== generation.current) return;
      if (force) invalidateHomePreview(c.id);
      setRecordings(r.items); setPage(1); setHasMore(!!r.hasMore);
    }).catch(e => { if (run === generation.current) setRecError(errorMessage(e)); }).finally(() => { if (run === generation.current) setBusy(false); });
  }, [recorded, fetchRecordings, refresh, c.id]);
  const more = () => {
    if (!hasMore || loadingMore.current) return;
    const run = generation.current; loadingMore.current = true;
    void fetchRecordings(page + 1, false).then(r => {
      if (run !== generation.current) return;
      setRecordings(previous => [...previous, ...r.items]); setPage(page + 1); setHasMore(!!r.hasMore);
    }).catch(e => { if (run === generation.current) setRecError(errorMessage(e)); }).finally(() => { if (run === generation.current) loadingMore.current = false; });
  };
  const moreRef = useRef(more); moreRef.current = more;
  const observeEnd = useCallback((element: HTMLElement | null) => {
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) moreRef.current(); }, { rootMargin: '600px 0px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const progress = useMemo(() => new Map(library.progress.map(p => [itemKey(p.item), p])), [library.progress]);
  const savedChannels = useMemo(() => new Set([...library.favorites, ...(library.queue || [])].filter(i => i.connectionId === c.id && i.type === 'live').map(i => i.id)), [library.favorites, library.queue, c.id]);
  const airing = (onNow || []).filter(channel => onAir(dvrProgrammes(channel), now).current);
  const preview = [...airing].sort((a, b) => Number(savedChannels.has(b.id)) - Number(savedChannels.has(a.id))).slice(0, 4);

  const nowCards = (channels: DvrChannel[]) => <div className="tp-grid c4">
    {channels.map(channel => {
      const { current } = onAir(dvrProgrammes(channel), now), item = channelItem(c, channel);
      const pct = current && progressAt(current, now);
      return <button type="button" key={channel.id} className="tp-card" onClick={() => onOpen(item)} aria-label={`Watch ${item.title}`}>
        <Thumb src={current?.image || channel.logo} title={item.title} format={current?.image ? 'landscape' : 'logo'} progress={current?.image ? pct : undefined}
          topRight={current?.image && channel.logo ? <LogoTile src={channel.logo} title={item.title} /> : undefined} />
        <span className="tp-cardtext"><b>{current?.title || item.title}</b><span>{[item.title, current && `until ${clock(current.end)}`].filter(Boolean).join(' · ')}</span>
          {!current?.image && pct !== undefined && <span className="lv-bar dv-logobar" aria-hidden="true"><i style={{ width: `${pct}%` }} /></span>}</span>
      </button>;
    })}
  </div>;

  const window = guideWindow(now);
  const guideRows = (guide || []).map(channel => ({ key: channel.id, item: channelItem(c, channel), programmes: dvrProgrammes(channel) }));
  const chosen = guideRows.find(row => row.key === selected) || guideRows[0];
  const chosenNow = chosen && onAir(chosen.programmes, now).current;

  return <div className="tp dv">
    <div className="tp-page dv-page">
      <div className="dv-head">
        <div className="dv-titles"><h1 className="dv-title">{c.name}</h1><span className="sub">{tab === 'recordings' ? 'Your recordings, newest first' : tab === 'guide' ? `Guide from ${clock(window.start)} to ${clock(window.end)}` : 'What your channels are showing now'}</span></div>
        <div className="dv-tools">
          <RefreshButton label="Refresh Channels DVR" disabled={busy} onRefresh={() => setRefresh(value => value + 1)} />
          {tabs.length > 1 && <SegmentedControl label="View" value={tab} options={tabs} onChange={setTab} className="dv-seg" />}
        </div>
      </div>
      {!tabs.length && <Empty title="Nothing shared from this DVR">Ask your server owner to share live TV or recordings.</Empty>}
      {liveError && tab !== 'recordings' && <div className="lv-note" role="alert"><b>{c.name}</b><span>{liveError}</span></div>}

      {tab === 'now' && (onNow === null ? <Busy label="Loading what’s on…" /> : onNow.length ? nowCards(onNow) : !liveError && <Empty title="No channels">Your DVR guide lists no channels right now.</Empty>)}

      {tab === 'guide' && (guide === null ? <Busy label="Loading the guide…" /> : guideRows.length ? <>
        {chosen && <section className="dv-chosen" aria-label="Selected channel">
          <LogoTile src={chosen.item.poster} title={chosen.item.title} />
          <div className="dv-chosentext"><span className="sub">{chosen.item.title}</span><b>{chosenNow?.title || chosen.item.title}</b>{chosenNow && <span className="sub">{clock(chosenNow.start)} – {clock(chosenNow.end)}</span>}</div>
          <Button variant="primary" small onClick={() => onOpen(chosen.item)}><Play fill="currentColor" aria-hidden="true" />Watch</Button>
        </section>}
        <LiveGuide now={now} rows={guideRows} selectedKey={chosen?.key} onSelect={row => setSelected(row.key)} />
      </> : !liveError && <Empty title="No guide data">Your DVR has no listings for the next few hours.</Empty>)}

      {tab === 'recordings' && <>
        {live && preview.length > 0 && <section className="tp-row" aria-labelledby="dvr-now">
          <div className="tp-rowhead"><h2 id="dvr-now">On Now</h2><button type="button" className="link" onClick={() => setTab('now')}>All channels</button></div>
          {nowCards(preview)}
        </section>}
        <section className="tp-row" aria-labelledby="dvr-rec">
          <div className="tp-rowhead"><h2 id="dvr-rec">Recordings</h2>
            <label className="lv-search dv-search"><Search aria-hidden="true" /><input className="tp-input" type="search" value={draft} placeholder="Search recordings" aria-label="Search recordings" onChange={e => setDraft(e.target.value)} /></label>
          </div>
          {recError && <div className="lv-note" role="alert"><b>{c.name}</b><span>{recError}</span></div>}
          {busy ? <Busy label="Loading recordings…" /> : recordings.length ? <div className="dv-list">
            {recordings.map(item => {
              const pct = recordingProgress(item, progress.get(itemKey(item))), episode = item.type === 'episode';
              const line = episode ? [item.seasonNumber !== undefined && item.episodeNumber !== undefined ? `S${item.seasonNumber} E${item.episodeNumber}` : '', item.title].filter(Boolean).join(' · ') : ['Movie', item.year].filter(Boolean).join(' · ');
              return <div className="dv-rec" key={itemKey(item)}>
                <button type="button" className="dv-play" onClick={() => onOpen(item)} aria-label={`Play ${episode && item.subtitle ? `${item.subtitle}, ${item.title}` : item.title}`}>
                  <span className="th">{(item.backdrop || item.poster) && <img src={item.backdrop || item.poster} alt="" loading="lazy" />}</span>
                  <span className="grow"><b>{episode ? item.subtitle || item.title : item.title}</b><span className="sub">{line}</span></span>
                  <span className="when sub">{[recordedWhen(item.recordedAt || item.addedAt), runtime(item.duration)].filter(Boolean).join(' · ')}</span>
                  <span className="state">{pct >= 97 ? <span className="sub dv-watched"><Check aria-hidden="true" />Watched</span>
                    : pct > 0 ? <span className="dv-bar" role="img" aria-label={`${Math.round(pct)}% watched`}><i style={{ width: `${pct}%` }} /></span>
                    : <span className="sub">Not started</span>}</span>
                </button>
                {details && <RoundButton label={`Details for ${item.title}`} onClick={() => details.onDetails(item)}><Info aria-hidden="true" /></RoundButton>}
              </div>;
            })}
            {hasMore && <div ref={observeEnd} className="lv-more"><Busy label="Loading more recordings…" /></div>}
          </div> : !recError && <Empty title={query ? 'No matching recordings' : 'No recordings yet'}>{query ? `Nothing matches “${query}”.` : 'Recordings appear here once your DVR has finished them.'}</Empty>}
        </section>
      </>}
    </div>
  </div>;
}
