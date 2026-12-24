import { Fragment, useContext, useEffect, useReducer, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useArtworkTint } from './design/artwork-tint';
import { Bookmark, Check, CheckCheck, Play, RotateCcw, SlidersHorizontal, StepForward, X } from 'lucide-react';
import { api, errorMessage } from './api';
import { episodesPath, episodeSeasons, episodesForSeason, episodeTitle, type EpisodeCatalog } from './episodes';
import { Busy, Modal, ModalCloseContext } from './components';
import { Button, RatingChips, RoundButton, Sheet, Switch, Thumb, TitleArt } from './design/ui';
import { heroCopy, runtime } from './home-rows';
import { otherVersions } from './library-rows';
import { searchConnection } from './global-search';
import { mediaServerNames, serverQuality } from './media-servers';
import { itemKey } from './types';
import type { Connection, MediaItem, PlaybackSettings, PlaybackOptions, PlayerPreferences } from './types';
import { defaultPlayerPreferences } from './player-preferences';
import { createDetailsState, detailsCanPlay, detailsPlaybackSettings, detailsReducer, startDetailsDiscovery } from './media-details-state';
import { FileBadges, TitleInformation, useTitleInfo } from './details-info';
import { useFileInfo } from './file-info';
import './details.css';

function timeLabel(seconds: number) {
  const time = Math.floor(seconds), minutes = Math.floor(time / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${String(time % 60).padStart(2, '0')}` : `${minutes}:${String(time % 60).padStart(2, '0')}`;
}
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase();
const versionSources = new Set(['plex', 'jellyfin', 'emby', 'silo', 'drive', 'local', 'xtream', 'm3u']);

function Choices({ label, value, choices, disabled, onChange }: { label: string; value: string; choices: { id: string; label: string }[]; disabled: boolean; onChange: (id: string) => void }) {
  return <div className="tp-group">
    <span className="eyebrow" id={`dt-${label}`}>{label}</span>
    <div className="tp-list" role="radiogroup" aria-labelledby={`dt-${label}`}>{choices.map(choice => <button type="button" className="tp-li" role="radio" key={choice.id} aria-checked={choice.id === value} disabled={disabled} onClick={() => onChange(choice.id)}>
      <span className="grow"><b>{choice.label}</b></span>{choice.id === value && <Check className="tp-check" aria-hidden="true" />}
    </button>)}</div>
  </div>;
}

function CastFace({ name, photo }: { name: string; photo?: string }) {
  const [broken, setBroken] = useState(false);
  return <span className="dt-face" aria-hidden="true">{photo && !broken ? <img src={photo} alt="" loading="lazy" onError={() => setBroken(true)} /> : initials(name)}</span>;
}

function CloseCover() {
  const close = useContext(ModalCloseContext);
  return <RoundButton className="dt-close" overArt label="Close" onClick={() => close?.()}><X aria-hidden="true" /></RoundButton>;
}

export default function MediaDetails({ item, onClose, onPlay, onFavorite, onSwitch, saved, connections = [], progressOf, onProgress, savedProgress }: {
  item: MediaItem;
  onClose: () => void;
  onPlay: (item: MediaItem, settings: PlaybackSettings) => void;
  onFavorite: (item: MediaItem) => void;
  onSwitch?: (item: MediaItem) => void;
  saved: boolean;
  connections?: Connection[];
  progressOf?: (item: MediaItem) => number | undefined;
  onProgress?: (item: MediaItem, seconds: number, duration: number, state: 'stopped' | 'reset') => void;
  savedProgress?: (item: MediaItem) => { seconds: number; duration: number } | undefined;
}) {
  const isStremio = item.providerType === 'stremio';
  const series = item.type === 'series' || item.type === 'episode' || item.type === 'folder' && !!item.seriesId;
  const [episodes, setEpisodes] = useState<MediaItem[]>([]);
  const [episodeLoading, setEpisodeLoading] = useState(series);
  const [episodeError, setEpisodeError] = useState('');
  const [season, setSeason] = useState<number | null>(null);
  const [sheet, setSheet] = useState<'options' | null>(null);
  const [versions, setVersions] = useState<MediaItem[]>([]);
  const [discovery, dispatchDiscovery] = useReducer(detailsReducer, item.type === 'series' || item.type === 'folder' ? null : item, createDetailsState);
  const { selected, options, error, profileSettings } = discovery;
  const serverType = connections.find(c => c.id === selected?.connectionId)?.type || selected?.providerType;
  const loading = discovery.status === 'pending';
  const settings = { ...(isStremio ? { sourceId: 'auto' } : {}), ...detailsPlaybackSettings(discovery) };
  const editSettings = (patch: PlaybackSettings) => dispatchDiscovery({ type: 'edit', patch });
  const [failedArtwork, setFailedArtwork] = useState('');
  const [expanded, setExpanded] = useState(false);
  const shown = useRef(item), carryEpisode = useRef<{ season?: number; episode?: number } | null>(null);
  const [switching, setSwitching] = useState(false);
  useEffect(() => {
    const previous = shown.current;
    if (itemKey(previous) === itemKey(item)) return;
    shown.current = item;
    setVersions(list => [previous, ...list.filter(v => itemKey(v) !== itemKey(item))]);
    setFailedArtwork(''); setExpanded(false); setEpisodeError(''); setSeason(null);
    if (series) { carryEpisode.current = selected?.type === 'episode' ? { season: selected.seasonNumber, episode: selected.episodeNumber } : null; setSwitching(true); }
    else dispatchDiscovery({ type: 'select', item });
  }, [item]);

  useEffect(() => {
    if (!series || !item.connectionId) { setEpisodeLoading(false); return; }
    const controller = new AbortController();
    void api<EpisodeCatalog>(episodesPath(item), undefined, undefined, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return;
        setEpisodes(result.items);
        const carried = carryEpisode.current; carryEpisode.current = null;
        const fallback = result.items.find(episode => (episode.resumeSeconds || 0) > 0 && !episode.watched) || result.items.find(episode => !episode.watched) || result.items[0] || null;
        if (carried) dispatchDiscovery({ type: 'select', item: result.items.find(episode => episode.seasonNumber === carried.season && episode.episodeNumber === carried.episode) || fallback });
        else dispatchDiscovery({ type: 'select-initial', item: fallback });
        setSwitching(false);
      })
      .catch(reason => { if (!controller.signal.aborted) { setEpisodeError(errorMessage(reason)); setSwitching(false); } })
      .finally(() => { if (!controller.signal.aborted) setEpisodeLoading(false); });
    return () => controller.abort();
  }, [item.id, item.connectionId, item.type, series]);

  useEffect(() => {
    if (!selected || item.unavailable) return;
    const identity = { key: itemKey(selected), selectionId: discovery.selectionId };
    dispatchDiscovery({ type: 'start', identity });
    return startDetailsDiscovery(async signal => {
      const preferences = api<PlayerPreferences>('/player/preferences', undefined, undefined, signal).catch(() => { signal.throwIfAborted(); return defaultPlayerPreferences; });
      const available = async (): Promise<PlaybackOptions> => {
        if (isStremio || serverQuality(serverType)) return api<PlaybackOptions>(`/playback/options?${new URLSearchParams({ connectionId: selected.connectionId || '', itemId: selected.id, kind: selected.type })}`, undefined, undefined, signal);
        const [{ resolvePlayback }, { createTesPlayAdapter }] = await Promise.all([import('./playback-selection'), import('./tesplayer-adapter')]);
        signal.throwIfAborted();
        const playback = await resolvePlayback(selected, {}, signal, defaultPlayerPreferences);
        const adapter = await createTesPlayAdapter(playback, selected, signal);
        return {
          audio: adapter.session.tracks.filter(track => track.kind === 'audio').map(track => ({ id: track.id, label: track.label || track.language || 'Audio', language: track.language || undefined })),
          subtitles: adapter.session.subtitles.map(track => ({ id: track.id, label: track.label, language: track.language || undefined })),
          qualities: adapter.session.qualities.map(quality => ({ id: quality.id, label: quality.label })),
        };
      };
      const [result, defaults] = await Promise.all([available(), preferences]);
      return { result, defaults };
    }, {
      onResult: ({ result, defaults }) => dispatchDiscovery({ type: 'resolved', identity, options: result, preferences: defaults }),
      onError: reason => dispatchDiscovery({ type: 'failed', identity, error: errorMessage(reason) }),
    });
  }, [selected, discovery.selectionId, serverType, isStremio, item.unavailable]);

  const sourceKey = connections.filter(c => versionSources.has(c.type)).map(c => c.id).join(',');
  useEffect(() => {
    if (!onSwitch || !['movie', 'series'].includes(item.type) || item.unavailable) return;
    const others = connections.filter(c => versionSources.has(c.type));
    if (!others.length) return;
    const controller = new AbortController();
    void Promise.allSettled(others.map(c => searchConnection(c, item.title, <T,>(path: string, signal: AbortSignal) => api<T>(path, undefined, undefined, signal), controller.signal)))
      .then(results => { if (!controller.signal.aborted) setVersions(otherVersions(item, results.flatMap(r => r.status === 'fulfilled' ? r.value.flatMap(group => group.items) : []))); });
    return () => controller.abort();
  }, [item.id, item.connectionId, item.title, sourceKey]);

  const [versionEpisodes, setVersionEpisodes] = useState<Map<string, MediaItem[]>>(() => new Map());
  const versionsKey = versions.map(itemKey).join(',');
  useEffect(() => {
    if (item.type !== 'series' || !versions.length) return;
    const controller = new AbortController();
    void Promise.allSettled(versions.filter(v => v.type === 'series').map(async v => [itemKey(v), (await api<EpisodeCatalog>(episodesPath(v), undefined, undefined, controller.signal)).items] as const))
      .then(results => { if (!controller.signal.aborted) setVersionEpisodes(new Map(results.flatMap(r => r.status === 'fulfilled' ? [r.value] : []))); });
    return () => controller.abort();
  }, [item.type, versionsKey]);
  const copiesOf = (playing: MediaItem): MediaItem[] => playing.type === 'episode'
    ? versions.flatMap(v => versionEpisodes.get(itemKey(v))?.find(e => e.seasonNumber === playing.seasonNumber && e.episodeNumber === playing.episodeNumber) || [])
    : versions.filter(v => v.type === playing.type);
  const play = (playing: MediaItem) => {
    const copies = [...(playing.alternates || []), ...copiesOf(playing)];
    onPlay(copies.length ? { ...playing, alternates: [...new Map(copies.map(copy => [itemKey(copy), copy])).values()] } : playing, options.directPlay ? { qualityId: 'auto', ...settings } : settings);
  };
  const picked = options.item || selected || item;
  const active = item.alternates?.length && picked.id === item.id && picked.connectionId === item.connectionId ? { ...picked, alternates: item.alternates } : picked;
  const baseOverview: MediaItem = item.type === 'series' || item.type === 'folder' ? { ...item, ...(options.item?.type === 'series' ? options.item : {}) } : { ...item, ...active };
  const richness = (copy: MediaItem) => (copy.description?.length || 0) / 40 + (copy.ratings?.length || 0) * 3 + (copy.genres?.length || 0) + (copy.backdrop ? 2 : 0) + (copy.logo ? 2 : 0) + (copy.year ? 1 : 0);
  const richest = [...(item.alternates || []), ...versions].filter(copy => copy.type === item.type).sort((a, b) => richness(b) - richness(a))[0];
  const overview: MediaItem = richest && richness(richest) > richness(baseOverview) ? { ...baseOverview,
    description: baseOverview.description || richest.description, ratings: (richest.ratings?.length || 0) > (baseOverview.ratings?.length || 0) ? richest.ratings : baseOverview.ratings,
    genres: baseOverview.genres?.length ? baseOverview.genres : richest.genres, year: baseOverview.year || richest.year, logo: baseOverview.logo || richest.logo } : baseOverview;
  const copy = heroCopy(overview);
  const artwork = item.backdrop || active.backdrop || richest?.backdrop || item.poster || active.poster;
  const tint = useArtworkTint(artwork && failedArtwork !== artwork ? artwork : undefined);
  const description = overview.description || item.description || '';
  const long = Array.from(description).length > 240;
  const seasonCount = episodeSeasons(episodes).filter(number => number > 0).length;
  const episodeText = selected?.type === 'episode' && selected.episodeNumber !== undefined ? `S${selected.seasonNumber ?? 0} · E${selected.episodeNumber}` : '';
  const [progressOverride, setProgressOverride] = useState<{ key: string; seconds: number } | null>(null);
  const activeKey = itemKey(active);
  const savedPosition = savedProgress?.(active);
  const duration = active.duration || savedPosition?.duration || 0;
  const resume = progressOverride?.key === activeKey ? progressOverride.seconds : active.resumeSeconds || savedPosition?.seconds || 0;
  const watched = progressOverride?.key === activeKey ? duration > 0 && resume / duration >= .97 : !!active.watched || (duration > 0 && resume / duration >= .97);
  const hasResume = resume > 0 && !watched;
  const setProgress = (seconds: number, state: 'stopped' | 'reset') => { setProgressOverride({ key: activeKey, seconds }); onProgress?.(active, seconds, duration, state); };
  const usesDefaults = settings.audioTrackId === profileSettings.audioTrackId && settings.subtitleTrackId === profileSettings.subtitleTrackId && settings.qualityId === profileSettings.qualityId;
  const canPlay = detailsCanPlay(discovery, item.unavailable) && !switching;
  const shownArtwork = artwork && failedArtwork !== artwork ? artwork : undefined;
  const [arts, setArts] = useState<string[]>(() => shownArtwork ? [shownArtwork] : []);
  useEffect(() => {
    if (!shownArtwork || arts[arts.length - 1] === shownArtwork) return;
    let live = true;
    const next = new Image();
    next.onload = next.onerror = () => { if (live) setArts(list => [...list.slice(-1), shownArtwork]); };
    next.src = shownArtwork;
    return () => { live = false; };
  }, [shownArtwork]);
  useEffect(() => { if (arts.length < 2) return; const timer = window.setTimeout(() => setArts(list => list.slice(-1)), 500); return () => window.clearTimeout(timer); }, [arts]);
  const meta = series ? [item.type === 'episode' ? 'Episode' : 'Series', overview.year, seasonCount ? `${seasonCount} ${seasonCount === 1 ? 'season' : 'seasons'}` : '', overview.genres?.[0] || overview.categoryLabel].filter(Boolean) as string[] : copy.meta;
  const seasons = episodeSeasons(episodes), shownSeason = season ?? selected?.seasonNumber ?? seasons[0] ?? 0;
  const seasonEpisodes = episodesForSeason(episodes, shownSeason);
  const titleInfo = useTitleInfo(item);
  const fileInfo = useFileInfo(active);
  const cast: { name: string; character?: string; photo?: string }[] = titleInfo.cast?.length ? titleInfo.cast : (overview.cast || []).map(name => ({ name }));
  const playLabel = `${hasResume && !settings.startOver ? 'Resume' : 'Play'}${episodeText ? ` ${episodeText}` : ''}`;

  return <Modal title={item.title} onClose={onClose} className="tp tp-details" header={<></>} motion="cover">
    <CloseCover />
    <div className="dt-body" style={tint ? { '--dt-tint': tint } as CSSProperties : undefined}>
    <section className="tp-hero dt-hero" aria-labelledby="dt-title">
      {arts.map((src, index) => <img key={src} src={src} alt="" className={index > 0 ? 'dt-art-in' : undefined} onError={() => setFailedArtwork(src)} />)}
      <div className="fade-l" /><div className="fade-b" />
      <div className="copy">
        <h1 id="dt-title" className="dt-titleart"><TitleArt item={item} title={copy.title} subtitle={series && selected && selected.type === 'episode' ? [episodeText, episodeTitle(selected.title)].filter(Boolean).join(' · ') : copy.subtitle} /></h1>
        <div className="dt-swap" key={itemKey(item)}>
        <div className="tp-meta">
          {meta.map((part, index) => <Fragment key={part}>{index > 0 && <span className="dot" aria-hidden="true" />}<span>{part}</span></Fragment>)}
          <span className="dot" aria-hidden="true" /><span>{item.source}</span>
        </div>
        {(copy.tags.length > 0 || (fileInfo.badges?.length ?? 0) > 0) && <div className="dt-tags">
          {copy.tags.map(tag => <span className="tp-tag" key={tag}>{tag}</span>)}
          <FileBadges badges={fileInfo.badges} shown={copy.tags} />
        </div>}
        <RatingChips ratings={overview.ratings} />
        {description && <p className={expanded ? 'dt-open' : ''}>{description}</p>}
        {long && <button type="button" className="dt-more" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? 'Show less' : 'Read more'}</button>}
        {item.unavailable && <p>{item.unavailableReason || 'This Watchlist title is not available on your Plex server.'}</p>}
        </div>
        <div className="tp-actions">
          {hasResume && !settings.startOver
            ? <Button variant="primary" className="dt-resume" disabled={!canPlay} style={{ '--dt-progress': `${duration ? Math.min(100, resume / duration * 100) : 0}%` } as CSSProperties}
                onClick={() => { if (canPlay) play(active); }} aria-label={`Resume${episodeText ? ` ${episodeText}` : ''} at ${timeLabel(resume)}`}>
                <StepForward fill="currentColor" aria-hidden="true" />Resume{episodeText ? ` ${episodeText}` : ''}<span className="dt-resume-time" aria-hidden="true">{timeLabel(resume)}</span>
              </Button>
            : <Button variant="primary" disabled={!canPlay} onClick={() => { if (canPlay) play(active); }}><Play fill="currentColor" aria-hidden="true" />{playLabel}</Button>}
          {!item.unavailable && <RoundButton overArt label={`${saved ? 'Remove from' : 'Add to'} My List`} aria-pressed={saved} onClick={() => onFavorite(item)}><Bookmark fill={saved ? 'currentColor' : 'none'} aria-hidden="true" /></RoundButton>}
          {selected && !item.unavailable && onProgress && duration > 0 && <RoundButton overArt label={watched ? 'Watched · mark as unwatched' : 'Mark as watched'} aria-pressed={watched} onClick={() => setProgress(watched ? 0 : duration, watched ? 'reset' : 'stopped')}><CheckCheck aria-hidden="true" /></RoundButton>}
          {selected && !item.unavailable && onProgress && (hasResume || watched) && <RoundButton overArt label="Start over and mark as unwatched" onClick={() => setProgress(0, 'reset')}><RotateCcw aria-hidden="true" /></RoundButton>}
          {selected && !item.unavailable && <RoundButton overArt label="Audio, subtitles and quality" onClick={() => setSheet('options')}><SlidersHorizontal aria-hidden="true" /></RoundButton>}
        </div>
        <span className="dt-status" role="status">{loading ? 'Finding audio, subtitles and quality…' : error ? 'Track choices could not load. Play uses your defaults.' : !usesDefaults ? 'Custom audio, subtitles or quality' : ''}</span>
      </div>
      {copy.credits.length > 0 && <div className="tp-credits">{copy.credits.map(c => <div key={c.label}>{c.label} <b>{c.names}</b></div>)}</div>}
    </section>

    <div className="tp-page dt-rows">
      {series && <section className="tp-row" aria-labelledby="dt-eps">
        <div className="tp-rowhead dt-epshead"><h2 id="dt-eps">Episodes</h2>
          {seasons.length > 1 && <div className="tp-seg dt-seasons" role="group" aria-label="Season">{seasons.map(number => <button type="button" key={number} aria-pressed={number === shownSeason} onClick={() => setSeason(number)}>{number ? `Season ${number}` : 'Specials'}</button>)}</div>}
        </div>
        {episodeLoading ? <Busy label="Loading seasons and episodes" /> : episodeError ? <p className="tp-foot" role="alert">{episodeError}</p> : !episodes.length ? <p className="tp-foot">No episodes available.</p> :
          <div className="tp-rail dt-eprail">{seasonEpisodes.map((episode, index) => {
            const chosen = !!selected && itemKey(selected) === itemKey(episode);
            const percent = progressOf?.(episode) ?? (episode.duration && episode.resumeSeconds ? episode.resumeSeconds / episode.duration * 100 : undefined);
            const watched = episode.watched || (percent ?? 0) >= 97;
            return <button type="button" className="tp-card dt-ep" key={itemKey(episode)} aria-pressed={chosen} onClick={() => dispatchDiscovery({ type: 'select', item: episode })}
              aria-label={`Choose episode ${episode.episodeNumber ?? index + 1}: ${episode.title}${watched ? ', watched' : ''}`}>
              <Thumb src={episode.poster || episode.backdrop} title={episode.title} progress={percent && !watched ? percent : undefined}>
                {chosen && <div className="corner"><span className="tp-pill-time dt-upnext">Up next</span></div>}
                {watched && <div className="corner-r"><span className="tp-pill-time">Watched</span></div>}
              </Thumb>
              <span className="tp-cardtext"><span>{[`E${episode.episodeNumber ?? index + 1}`, runtime(episode.duration)].filter(Boolean).join(' · ')}</span><b>{episodeTitle(episode.title)}</b>{episode.description && <span className="dt-clamp">{episode.description}</span>}</span>
            </button>;
          })}</div>}
      </section>}
      {cast.length > 0 && <section className="tp-row" aria-labelledby="dt-cast">
        <div className="tp-rowhead"><h2 id="dt-cast">Cast</h2></div>
        <ul className="dt-cast">{cast.map(person => <li key={person.name + (person.character || '')}><CastFace name={person.name} photo={person.photo} /><b>{person.name}</b>{person.character && <span className="dt-role">{person.character}</span>}</li>)}</ul>
      </section>}
      <TitleInformation item={item} info={titleInfo} sources={[...new Set([item.source, ...versions.map(v => v.source)])]} file={fileInfo} />
    </div>

    {sheet === 'options' && selected && <Sheet title="Playback" onClose={() => setSheet(null)} trailing={<Button small variant="primary" disabled={!canPlay} onClick={() => { setSheet(null); if (canPlay) play(active); }}>Play</Button>}>
      {loading && <Busy label="Finding available tracks and quality" />}
      {error && <p className="tp-foot" role="status">Options could not load: {error} You can still try automatic playback.</p>}
      {options.note && <p className="tp-foot" role="status">{options.note}</p>}
      {isStremio && <Choices label="Source" value={settings.sourceId || 'auto'} disabled={loading} onChange={sourceId => editSettings({ sourceId })}
        choices={[{ id: 'auto', label: 'Automatic source' }, ...(options.sources || []).filter(source => !source.unavailable).map(source => ({ id: source.id, label: `${source.addon} · ${source.label}${source.description ? ' · ' + source.description.slice(0, 100) : ''}` }))]} />}
      <Choices label="Audio" value={settings.audioTrackId || 'default'} disabled={loading} onChange={audioTrackId => editSettings({ audioTrackId })} choices={[{ id: 'default', label: 'Source default' }, ...options.audio]} />
      <Choices label="Subtitles" value={settings.subtitleTrackId || 'default'} disabled={loading} onChange={subtitleTrackId => editSettings({ subtitleTrackId })} choices={[{ id: 'default', label: 'Profile default' }, { id: 'off', label: 'Off' }, ...options.subtitles]} />
      {!options.directPlay && <Choices label="Quality" value={settings.qualityId || 'auto'} disabled={loading} onChange={qualityId => editSettings({ qualityId })}
        choices={[...(!options.qualities.some(quality => quality.id === 'auto') ? [{ id: 'auto', label: 'Auto' }] : []), ...options.qualities]} />}
      <div className="tp-list">
        <div className="tp-li"><span className="grow"><b>Start from the beginning</b>{hasResume && <span>Otherwise resumes at {timeLabel(resume)}</span>}</span><Switch label="Start from the beginning" checked={!!settings.startOver} onChange={startOver => editSettings({ startOver })} /></div>
        {serverQuality(serverType) && options.directPlay === false && <div className="tp-li"><span className="grow"><b>Compatibility mode</b><span>{mediaServerNames[serverType || '']} converts the stream for this screen</span></span><Switch label="Use compatibility mode" checked={!!settings.compatibility} onChange={compatibility => editSettings({ compatibility })} /></div>}
      </div>
      <p className="tp-foot">{usesDefaults ? 'These are your profile defaults.' : 'These choices apply to this play only.'}</p>
    </Sheet>}
    </div>
  </Modal>;
}
