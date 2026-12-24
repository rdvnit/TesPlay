import './live-tv.css';
import { memo, useCallback, useRef, useState } from 'react';
import type { Ref } from 'react';
import { Bell, History } from 'lucide-react';
import LongList from './LongList';
import { tintTile } from './design/logo-gradient';
import { canCatchUp, clock, guideCells, guideWindow, timeRange } from './live-tv';
import type { Programme } from './live-tv';
import type { MediaItem } from './types';

const initials = (text: string) => text.replace(/^\d+(\.\d+)?\s+/, '').split(/\s+/).filter(Boolean).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase();

export function LogoTile({ src, title }: { src?: string; title: string }) {
  const [failed, setFailed] = useState('');
  return <span className="lv-tile" aria-hidden="true">{src && failed !== src ? <img src={src} alt="" loading="lazy" onLoad={event => tintTile(event.currentTarget)} onError={() => setFailed(src)} /> : initials(title)}</span>;
}

export type GuideRow = { key: string; item: MediaItem; programmes?: Programme[]; noGuide?: boolean };

const GuideLine = memo(function GuideLine({ rowKey, item, programmes, noGuide, selected, now, start, end, reminded, rowRef, onSelect }: Omit<GuideRow, 'key'> & {
  rowKey: string; selected: boolean; now: number; start: number; end: number; reminded?: (row: GuideRow, programme: Programme) => boolean; rowRef?: Ref<HTMLDivElement>; onSelect: (row: GuideRow, programme?: Programme) => void;
}) {
  const row = { key: rowKey, item, programmes, noGuide }, at = (time: number) => `${(time - start) / (end - start) * 100}%`;
  const cells = guideCells(programmes, start, end);
  return <div className="lg-row" role="row" data-key={row.key} ref={rowRef}>
    <button type="button" role="rowheader" className={`lg-chan${selected ? ' is-on' : ''}`} aria-pressed={selected} onClick={() => onSelect(row)}>
      <LogoTile src={row.item.poster} title={row.item.title} /><b>{row.item.title}</b>
      {!!row.item.catchupDays && <History className="lg-catchup" aria-label={`Catch-up, ${row.item.catchupDays} ${row.item.catchupDays === 1 ? 'day' : 'days'}`} />}
    </button>
    <div className="lg-track" role="cell">
      {cells.length ? cells.map(({ programme, left, width }) => {
        const live = programme.start <= now && now < programme.end, past = programme.end <= now, replay = canCatchUp(row.item, programme, now);
        const bell = programme.start > now && !!reminded?.(row, programme);
        return <button type="button" key={programme.start} className={`lg-cell${live ? ' is-now' : ''}${past ? ' is-past' : ''}${replay ? ' is-replay' : ''}${bell ? ' is-reminded' : ''}`} style={{ left: `${left}%`, width: `calc(${width}% - 4px)` }}
          aria-label={`${row.item.title}: ${programme.title}, ${timeRange(programme)}${replay ? ', watch from the start' : ''}${programme.start > now ? bell ? ', reminder set' : ', remind me' : ''}`} onClick={() => onSelect(row, programme)}>
          <b>{bell && <Bell className="lg-bell" aria-hidden="true" />}{programme.title}</b><span>{timeRange(programme)}</span>
        </button>;
      }) : <span className="lg-none faint">{row.noGuide ? 'No guide from this source' : row.programmes ? 'Nothing listed in this window' : 'Loading guide…'}</span>}
      {now >= start && now < end && <i className="lg-now" style={{ left: at(now) }} aria-hidden="true" />}
    </div>
  </div>;
});

export default function LiveGuide({ rows, now, shiftHours = 0, selectedKey, onSelect, reminded, rowRef }: {
  rows: GuideRow[]; now: number; selectedKey?: string;
  shiftHours?: number;
  onSelect: (row: GuideRow, programme?: Programme) => void;
  reminded?: (row: GuideRow, programme: Programme) => boolean;
  rowRef?: Ref<HTMLDivElement>;
}) {
  const latest = useRef(onSelect); latest.current = onSelect;
  const select = useCallback((row: GuideRow, programme?: Programme) => latest.current(row, programme), []);
  const window = guideWindow(now, 3, shiftHours), span = window.end - window.start;
  const at = (time: number) => `${(time - window.start) / span * 100}%`;
  return <div className="lg-scroll">
    <div className="lg-table" role="table" aria-label="TV guide">
      <div className="lg-head" role="row">
        <span className="lg-corner" role="columnheader">Channel</span>
        <div className="lg-track" role="columnheader" aria-label={`From ${clock(window.start)}`}>
          {window.ticks.map(tick => <span key={tick} className="lg-tick" style={{ left: at(tick) }}>{clock(tick)}</span>)}
          {now >= window.start && now < window.end && <i className="lg-now" style={{ left: at(now) }} aria-hidden="true" />}
        </div>
      </div>
      <LongList items={rows} size={20} rowHeight={60} className="lg-rows" role="rowgroup" render={row => <GuideLine key={row.key} rowKey={row.key} item={row.item} programmes={row.programmes} noGuide={row.noGuide} selected={row.key === selectedKey} now={now} start={window.start} end={window.end} reminded={reminded} rowRef={rowRef} onSelect={select} />} />
    </div>
  </div>;
}
