import { useEffect, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { api, errorMessage } from './api';
import { Busy } from './components';
import { LibraryTile } from './LibraryTile';
import type { TileActions } from './LibraryTile';
import { itemKey } from './types';
import type { MediaItem } from './types';

type Tile = { id: string; title: string; group: string };
type Result = { id: string; title: string; items: MediaItem[]; checked: number; failed: number };
const hue = (text: string) => [...text].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) % 360, 7);

export default function Discover({ actions }: { actions: TileActions }) {
  const [tiles, setTiles] = useState<Tile[] | null>(null), [configured, setConfigured] = useState(true);
  const [open, setOpen] = useState<Tile | null>(null), [result, setResult] = useState<Result | null>(null), [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void api<{ configured: boolean; lists: Tile[] }>('/discover', undefined, undefined, controller.signal)
      .then(r => { setConfigured(r.configured); setTiles(r.lists); }).catch(() => setTiles([]));
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setResult(null); setError('');
    void api<Result>(`/discover/${encodeURIComponent(open.id)}`, undefined, undefined, controller.signal)
      .then(setResult).catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); });
    return () => controller.abort();
  }, [open]);
  if (!tiles?.length || !configured) return null;
  if (open) return <section className="tp-row dc-list" aria-labelledby="dc-title">
    <div className="tp-rowhead dc-head">
      <button type="button" className="tp-btn glass tp-round" aria-label="Back to Discover" onClick={() => setOpen(null)}><ChevronLeft aria-hidden="true" /></button>
      <h2 id="dc-title">{open.title}</h2>
    </div>
    {error ? <p className="form-error" role="alert">{error}</p> : !result ? <Busy label="Looking through your libraries…" /> : result.items.length ? <>
      <p className="sub dc-note">{result.items.length} of the {result.checked} titles on this list are in your libraries.</p>
      <div className="tp-grid c6">{result.items.map(item => <LibraryTile key={itemKey(item)} item={item} actions={actions} format="poster" src={item.poster} heading={item.title}
        caption={[item.type === 'series' || item.type === 'folder' ? 'Series' : 'Movie', item.year, item.source].filter(Boolean).join(' · ')} />)}</div>
    </> : <p className="sub dc-note">None of the {result.checked} titles on this list are in your libraries yet.</p>}
    {result?.failed ? <p className="sub dc-note">{result.failed} {result.failed === 1 ? 'source' : 'sources'} could not be searched just now.</p> : null}
  </section>;
  const groups = [...new Set(tiles.map(t => t.group))];
  return <>{groups.map(group => <section className="tp-row" key={group} aria-labelledby={`dc-${group}`}>
    <div className="tp-rowhead"><h2 id={`dc-${group}`}>{group === 'Lists' ? 'Discover' : group}</h2></div>
    <div className="dc-tiles">{tiles.filter(t => t.group === group).map(t =>
      <button type="button" key={t.id} className="dc-tile" style={{ '--dc-hue': hue(t.title) } as React.CSSProperties} onClick={() => setOpen(t)}><b>{t.title}</b></button>)}</div>
  </section>)}</>;
}
