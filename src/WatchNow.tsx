import { useEffect, useState } from 'react';
import { api } from './api';
import { Thumb } from './design/ui';
import { epgProgrammes, onAir, progressAt, type Programme } from './live-tv';
import { itemKey, type MediaItem } from './types';

const guides = new Map<string, { at: number; programmes: Programme[] }>();
const FRESH = 15 * 60_000;
const hasGuide = (item: MediaItem) => item.providerType === 'xtream' || item.providerType === 'm3u';

export function WatchNow({ items, onOpen }: { items: MediaItem[]; onOpen: (item: MediaItem) => void }) {
  const [now, setNow] = useState(() => Date.now() / 1000);
  const [, setVersion] = useState(0);
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now() / 1000), 30_000); return () => window.clearInterval(timer); }, []);
  const wanted = items.filter(item => hasGuide(item) && (guides.get(itemKey(item))?.at ?? 0) < Date.now() - FRESH).map(itemKey).join(',');
  useEffect(() => {
    const queue = items.filter(item => wanted.split(',').includes(itemKey(item)));
    let live = true;
    const next = async (): Promise<void> => {
      const item = queue.shift();
      if (!item || !live) return;
      try {
        const r = await api<{ programs: { title: string; start: string; end: string; description?: string }[] }>(`/epg?${new URLSearchParams({ connectionId: item.connectionId || '', itemId: item.id })}`);
        guides.set(itemKey(item), { at: Date.now(), programmes: epgProgrammes(r.programs) });
      } catch { guides.set(itemKey(item), { at: Date.now(), programmes: [] }); }
      if (live) setVersion(v => v + 1);
      return next();
    };
    void Promise.all([next(), next(), next()]);
    return () => { live = false; };
  }, [wanted]);
  return <div className="wn-grid">
    {items.map(item => {
      const { current } = onAir(guides.get(itemKey(item))?.programmes, now);
      return <button type="button" className="wn-item" key={itemKey(item)} onClick={() => onOpen(item)} aria-label={`Watch ${item.title}${current ? `, now: ${current.title}` : ''}`}>
        <span className="wn-thumb">
          <Thumb src={current?.image || item.poster} title={item.title} format={current?.image ? 'landscape' : 'logo'} />
          {current && <span className="wn-bar" aria-hidden="true"><i style={{ width: `${progressAt(current, now)}%` }} /></span>}
        </span>
        <span className="wn-text"><b>{current?.title || item.title}</b><span>{current ? item.title : item.source}</span></span>
      </button>;
    })}
  </div>;
}
