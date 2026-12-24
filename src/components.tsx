import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  X,
  Play,
  ChevronRight,
  Film,
  LoaderCircle,
} from "lucide-react";
import { services } from "./catalog";
import { RefreshCw } from "lucide-react";
import type { MediaItem } from "./types";
import { LibraryTile } from "./LibraryTile";
import { animateIn, animateOut, type ModalMotion } from "./design/motion";
export const ModalCloseContext = createContext<(() => void) | null>(null);
export const useModalClose = (fallback: () => void) => useContext(ModalCloseContext) ?? fallback;
export const MediaDetailsContext = createContext<{onDetails:(item:MediaItem)=>void;onPlay:(item:MediaItem)=>void}|null>(null);
export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <div className="brand">
      <Play size={29} strokeWidth={2.3} fill="currentColor" />
      {!compact && (
        <span>
          TesPlay<span className="brand-dot">.</span>
        </span>
      )}
    </div>
  );
}
export function YouTubeLogo({className = ""}: {className?: string}) {
  return <svg className={`youtube-logo ${className}`} viewBox="0 0 32 23" aria-hidden="true"><path fill="#ff4545" d="M31.3 3.6A4 4 0 0 0 28.5.8C26 0 16 0 16 0S6 0 3.5.8A4 4 0 0 0 .7 3.6C0 6.1 0 11.5 0 11.5s0 5.4.7 7.9a4 4 0 0 0 2.8 2.8C6 23 16 23 16 23s10 0 12.5-.8a4 4 0 0 0 2.8-2.8c.7-2.5.7-7.9.7-7.9s0-5.4-.7-7.9Z"/><path fill="white" d="m12.8 16.4 8.3-4.9-8.3-4.9Z"/></svg>;
}
export function ConnectorLogo({type}: {type:string}) {
  const service = services.find(s => s.id === (type==='m3u'?'xtream':type));
  return <span className={`service-logo ${service?.id || type}`} style={{color:service?.color}}>{type==='youtube'?<YouTubeLogo/>:service?.letters || type.slice(0,1).toUpperCase()}</span>;
}
export function RefreshButton({onRefresh, disabled=false, label='Refresh content'}: {onRefresh:()=>void;disabled?:boolean;label?:string}) {
  const [confirm,setConfirm]=useState(false);
  return <><button type="button" className="icon-button" aria-label={label} disabled={disabled} onClick={()=>setConfirm(true)}><RefreshCw size={18}/></button>{confirm&&<Modal title="Refresh your content?" onClose={()=>setConfirm(false)}><p>Are you sure? Refreshing your connected libraries may take a while.</p><div className="form-actions"><button className="button primary" onClick={()=>{setConfirm(false);onRefresh();}}>Refresh content</button><button className="button ghost" onClick={()=>setConfirm(false)}>Cancel</button></div></Modal>}</>;
}
export const cardFormat = (item: MediaItem) => item.artwork || (item.type==='live'||item.type==='audio' ? 'logo' : ['movie','series'].includes(item.type) || item.providerType==='plex' && item.contentKind==='series' ? 'poster' : 'thumbnail');
export function Busy({ label = "Loading your library" }: { label?: string }) {
  return (
    <div className="busy" role="status">
      <LoaderCircle className="spin" size={26} />
      <span>{label}</span>
    </div>
  );
}
export function Empty({
  icon = <Film size={34} />,
  title,
  children,
  action,
}: {
  icon?: ReactNode;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <span className="empty-icon">{icon}</span>
      <h2>{title}</h2>
      <p>{children}</p>
      {action}
    </div>
  );
}
export function Modal({
  title,
  onClose,
  children,
  wide = false,
  className = "",
  header,
  motion,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  className?: string;
  header?: ReactNode;
  motion?: ModalMotion;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closing = useRef(false), unmounted = useRef(false);
  const latestClose = useRef(onClose);
  latestClose.current = onClose;
  useEffect(() => {
    const d = dialog.current!;
    unmounted.current = false;
    d.showModal();
    d.querySelector<HTMLElement>('[data-autofocus]')?.focus({ preventScroll: true });
    if (!document.activeElement?.matches('input, select, textarea')) { d.tabIndex = -1; d.focus({ preventScroll: true }); }
    if (motion) animateIn(d, motion);
    return () => { unmounted.current = true; d.close(); };
  }, []);
  const requestClose = useCallback(() => {
    if (closing.current) return;
    const exit = motion && dialog.current ? animateOut(dialog.current, motion) : null;
    if (!exit) { latestClose.current(); return; }
    closing.current = true;
    const done = () => { closing.current = false; if (!unmounted.current) latestClose.current(); };
    exit.finished.then(done, done);
  }, [motion]);
  return (
    <dialog
      ref={dialog}
      className={`modal ${wide ? "wide" : ""} ${className}`}
      aria-label={title}
      onCancel={(event) => { event.stopPropagation(); if (motion) event.preventDefault(); requestClose(); }}
      onClick={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div className="modal-content">
        {header ?? <header className="modal-head">
          <h2>{title}</h2>
          <button
            className="icon-button"
            onClick={requestClose}
            aria-label="Close dialog"
          >
            <X />
          </button>
        </header>}
        <ModalCloseContext.Provider value={requestClose}>{children}</ModalCloseContext.Provider>
      </div>
    </dialog>
  );
}

export function Card({
  item,
  onOpen,
  onFavorite,
  saved = false,
  progress,
  presentation,
}: {
  item: MediaItem;
  onOpen: (i: MediaItem) => void;
  onFavorite?: (i: MediaItem) => void;
  saved?: boolean;
  progress?: number;
  presentation?: "continue";
}) {
  const kind = cardFormat(item);
  const format = presentation === "continue" || kind === "thumbnail" ? "landscape" : kind === "logo" ? "logo" : "poster";
  const src = format === "landscape" ? item.backdrop || item.poster : item.poster;
  return <LibraryTile item={item} actions={{ onOpen, onFavorite, saved: () => saved }} format={format} src={src}
    fallback={src !== item.poster ? item.poster : undefined} heading={item.title} progress={progress}
    caption={[item.unavailable ? "Not on this server" : item.year, item.categoryLabel || item.category || item.source].filter(Boolean).join(" · ")} />;
}
export function Row({
  title,
  subtitle,
  items,
  onOpen,
  onFavorite,
  isSaved,
  more,
  progress,
  presentation,
}: {
  title: string;
  subtitle?: string;
  items: MediaItem[];
  onOpen: (i: MediaItem) => void;
  onFavorite?: (i: MediaItem) => void;
  isSaved?: (i: MediaItem) => boolean;
  more?: () => void;
  progress?: (i: MediaItem) => number | undefined;
  presentation?: "continue";
}) {
  const rail = useRef<HTMLDivElement>(null);
  return (
    <section className="media-section">
      <div className="section-heading">
        <div>
          <h2>{more ? <button className="row-title" onClick={more}>{title}<ChevronRight size={18}/></button> : title}</h2>
          {subtitle && <p>{subtitle}</p>}
        </div>
        <div className="row-actions">
          {more && (
            <button className="text-button" onClick={more}>
              View all <ChevronRight size={16} />
            </button>
          )}
          <button
            className="icon-button rail-next"
            aria-label={`Scroll ${title}`}
            onClick={() =>
              rail.current?.scrollBy({ left: 560, behavior: "smooth" })
            }
          >
            <ChevronRight size={21} />
          </button>
        </div>
      </div>
      <div className="media-rail" ref={rail}>
        {items.map((item) => (
          <Card
            key={`${item.connectionId || item.source}:${item.type}:${item.id}`}
            item={item}
            onOpen={onOpen}
            onFavorite={onFavorite}
            saved={isSaved?.(item)}
            progress={progress?.(item)}
            presentation={presentation}
          />
        ))}
      </div>
    </section>
  );
}
