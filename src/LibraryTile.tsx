import './library.css';
import { useContext, useRef, useState } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import { Bookmark, Clock, Info, ListPlus, Play } from 'lucide-react';
import { MediaDetailsContext } from './components';
import { MediaTile, Sheet } from './design/ui';
import type { MediaItem } from './types';

export const opensDetails = (item: MediaItem) => ['movie', 'series', 'episode', 'video'].includes(item.type) || item.type === 'folder' && !!item.seriesId;
const youtube = (item: MediaItem) => item.providerType === 'youtube' || item.source === 'YouTube';

export type TileActions = {
  onOpen: (item: MediaItem) => void;
  onDetails?: (item: MediaItem) => void;
  onFavorite?: (item: MediaItem) => void;
  saved?: (item: MediaItem) => boolean;
  onGuide?: (item: MediaItem) => void;
};
export type TileExtra = { label: string; icon?: ReactNode; onSelect: () => void };

export function useLongPress(onLong: () => void, delay = 550) {
  const timer = useRef(0), fired = useRef(false), start = useRef<{ x: number; y: number } | null>(null);
  const cancel = () => { window.clearTimeout(timer.current); start.current = null; };
  const fire = () => { if (fired.current) return; fired.current = true; cancel(); onLong(); };
  return {
    onPointerDown: (event: PointerEvent) => {
      fired.current = false;
      if (event.button !== 0) return;
      start.current = { x: event.clientX, y: event.clientY };
      timer.current = window.setTimeout(fire, delay);
    },
    onPointerMove: (event: PointerEvent) => { if (start.current && Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > 10) cancel(); },
    onPointerUp: cancel, onPointerCancel: cancel, onPointerLeave: cancel,
    onContextMenu: (event: { preventDefault: () => void }) => { event.preventDefault(); fire(); },
    onClickCapture: (event: { preventDefault: () => void; stopPropagation: () => void }) => { if (fired.current) { event.preventDefault(); event.stopPropagation(); fired.current = false; } },
  };
}

export function ItemActions({ item, actions, extra = [], onClose }: { item: MediaItem; actions: TileActions; extra?: TileExtra[]; onClose: () => void }) {
  const details = useContext(MediaDetailsContext);
  const run = (action: () => void) => () => { onClose(); action(); };
  const saved = actions.saved?.(item) || false, list = youtube(item) ? 'Watch playlist' : 'My List';
  return <Sheet title={item.title} onClose={onClose}>
    <div className="tp-list">
      <button type="button" className="tp-li" disabled={item.unavailable} onClick={run(() => actions.onOpen(item))}><Play aria-hidden="true" className="tp-chev" /><span className="grow"><b>{item.type === 'live' ? 'Watch' : item.type === 'folder' ? 'Browse' : 'Play'}</b></span></button>
      {details && opensDetails(item) && <button type="button" className="tp-li" onClick={run(() => details.onDetails(item))}><Info aria-hidden="true" className="tp-chev" /><span className="grow"><b>Details</b></span></button>}
      {actions.onFavorite && item.type !== 'folder' && !item.unavailable && <button type="button" className="tp-li" aria-pressed={saved} onClick={run(() => actions.onFavorite!(item))}>
        {youtube(item) ? <ListPlus aria-hidden="true" className="tp-chev" /> : <Bookmark aria-hidden="true" className="tp-chev" fill={saved ? 'currentColor' : 'none'} />}<span className="grow"><b>{saved ? `Remove from ${list}` : `Add to ${list}`}</b></span></button>}
      {actions.onGuide && item.type === 'live' && item.providerType === 'xtream' && <button type="button" className="tp-li" onClick={run(() => actions.onGuide!(item))}><Clock aria-hidden="true" className="tp-chev" /><span className="grow"><b>Program guide</b></span></button>}
      {extra.map(action => <button type="button" className="tp-li" key={action.label} onClick={run(action.onSelect)}>{action.icon}<span className="grow"><b>{action.label}</b></span></button>)}
    </div>
    {item.unavailable && <p className="tp-foot">{item.unavailableReason || 'This title is not available on your server.'}</p>}
  </Sheet>;
}

type TileProps = Omit<Parameters<typeof MediaTile>[0], 'onClick' | 'title'> & { item: MediaItem; actions: TileActions; extra?: TileExtra[]; onClick?: () => void };
export function LibraryTile({ item, actions, extra, onClick, label, ...tile }: TileProps) {
  const details = useContext(MediaDetailsContext);
  const [menu, setMenu] = useState(false);
  const press = useLongPress(() => setMenu(true));
  const tap = onClick || (() => details && opensDetails(item) ? details.onDetails(item) : actions.onOpen(item));
  return <div className="lib-tile" {...press}>
    <MediaTile title={item.title} disabled={item.unavailable} onClick={tap} label={label || `${details && opensDetails(item) && !onClick ? 'Details for' : item.type === 'folder' ? 'Browse' : item.type === 'live' ? 'Watch' : 'Play'} ${item.title}`} logoFor={tile.art ? item : undefined} {...tile} />
    {details && opensDetails(item) && !item.unavailable && <button type="button" className="lib-info" aria-label={`Details for ${item.title}`} title="Details" onClick={() => details.onDetails(item)}><Info aria-hidden="true" /></button>}
    {menu && <ItemActions item={item} actions={actions} extra={extra} onClose={() => setMenu(false)} />}
  </div>;
}
