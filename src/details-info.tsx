import { useEffect, useState } from 'react';
import { api } from './api';
import { categoryName, runtime } from './home-rows';
import type { MediaItem } from './types';
import type { FileInfo } from './file-info';

export type TitleInfo = {
  originalTitle?: string; releaseDate?: string; lastAirDate?: string; status?: string; seasons?: number; episodes?: number;
  runtime?: number; genres?: string[]; originalLanguage?: string; countries?: string[]; networks?: string[]; studios?: string[];
  directors?: string[]; writers?: string[]; producers?: string[]; budget?: number; revenue?: number;
  cast?: { name: string; character?: string; photo?: string }[];
};

export function useTitleInfo(item: MediaItem): TitleInfo {
  const [info, setInfo] = useState<{ key: string; value: TitleInfo }>();
  const series = item.type === 'series';
  const key = ['movie', 'series'].includes(item.type) ? `${item.type}:${item.title}:${item.year || ''}` : '';
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    void api<TitleInfo>(`/tmdb/info?${new URLSearchParams({ kind: series ? 'series' : 'movie', title: item.title, ...(item.year ? { year: item.year } : {}) })}`, undefined, undefined, controller.signal)
      .then(value => { if (!controller.signal.aborted) setInfo({ key, value }); }, () => {});
    return () => controller.abort();
  }, [key]);
  return info?.key === key ? info.value : {};
}

const date = (value?: string) => { const d = value ? new Date(value) : null; return d && !Number.isNaN(+d) ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : undefined; };
const money = (value?: number) => value ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(value) : undefined;
const list = (values?: string[]) => values?.length ? values.join(', ') : undefined;

export function TitleInformation({ item, info, sources, file = {} }: { item: MediaItem; info: TitleInfo; sources: string[]; file?: FileInfo }) {
  const series = item.type === 'series';
  const rows: [string, string | undefined][] = [
    ['Source', list(sources)],
    ['Category', categoryName(item.categoryLabel) || (series ? 'Series' : 'Movies')],
    ['Full title', item.title],
    ['Original title', info.originalTitle],
    [series ? 'Created by' : 'Director', list(info.directors) || list(item.directors)],
    ['Writers', list(info.writers)],
    ['Producers', list(info.producers)],
    ['Genres', list(info.genres) || list(item.genres)],
    [series ? 'First aired' : 'Release date', date(info.releaseDate) || item.year],
    ...(series ? [['Last aired', date(info.lastAirDate)], ['Status', info.status], ['Seasons', info.seasons ? `${info.seasons} · ${info.episodes || '?'} episodes` : undefined]] as [string, string | undefined][] : []),
    ['Runtime', runtime(item.duration) || (info.runtime ? runtime(info.runtime * 60) : undefined)],
    ['Original language', info.originalLanguage],
    ['Production countries', list(info.countries)],
    [series ? 'Network' : 'Studio', list(series ? info.networks : info.studios)],
    ['Budget', money(info.budget)],
    ['Revenue', money(info.revenue)],
    ['Added', date(item.addedAt)],
  ];
  const shown = rows.filter((row): row is [string, string] => !!row[1]);
  const fileRows = fileDetails(file);
  if (!shown.length && !fileRows.length) return null;
  return <section className="tp-row" aria-labelledby="dt-info">
    <div className="tp-rowhead"><h2 id="dt-info">Information</h2></div>
    {shown.length > 0 && <dl className="dt-info">{shown.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
    {fileRows.length > 0 && <>
      <h3 className="eyebrow dt-infohead" id="dt-file">File</h3>
      <dl className="dt-info" aria-labelledby="dt-file">{fileRows.map(([label, value]) => <div key={label}><dt>{label}</dt>
        <dd>{Array.isArray(value) ? value.map((line, index) => <span className="dt-line" key={index}>{line}</span>) : value}</dd></div>)}</dl>
    </>}
  </section>;
}

const join = (...parts: (string | number | false | undefined)[]) => parts.filter(Boolean).join(' · ') || undefined;
const bitrate = (kbps?: number) => !kbps ? undefined : kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${Math.round(kbps)} kbps`;
const bytes = (value?: number) => !value ? undefined : value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(value / 1024 ** 2))} MB`;
const hdrNames: Record<string, string> = { DV: 'Dolby Vision', 'HDR10+': 'HDR10+', HDR10: 'HDR10', HLG: 'HLG' };

function fileDetails(file: FileInfo): [string, string | string[]][] {
  const video = file.video || {};
  const range = (video.hdr || []).map(name => name === 'DV' && video.dvProfile ? `Dolby Vision ${video.dvProfile}` : hdrNames[name] || name);
  const rows: [string, string | string[] | undefined][] = [
    ['File name', file.name],
    ['Container', file.container],
    ['Resolution', file.width && file.height ? `${file.width}×${file.height}${file.quality ? ` (${file.quality})` : ''}` : file.quality],
    ['Video', join(video.codec, video.profile, video.bitDepth && `${video.bitDepth}-bit`, ...range)],
    ['Bitrate', bitrate(file.bitrate)],
    ['File size', bytes(file.size)],
    ['Duration', runtime(file.duration) || undefined],
    ['Audio', file.audio?.map(track => join(track.language || 'Unknown language', [track.codec, track.channels].filter(Boolean).join(' '), track.atmos && 'Dolby Atmos', track.dtsx && 'DTS:X')!)],
    ['Subtitles', file.subtitles?.map(track => join(track.language || 'Unknown language', track.format, track.forced && 'Forced')!)],
  ];
  return rows.filter((row): row is [string, string | string[]] => Array.isArray(row[1]) ? row[1].length > 0 : !!row[1]);
}

export function FileBadges({ badges, shown = [] }: { badges?: string[]; shown?: string[] }) {
  return <>{badges?.filter(badge => !shown.includes(badge)).map(badge => <span className="tp-tag" key={badge}>{badge}</span>)}</>;
}
