import { useState } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { X } from 'lucide-react';
import { Modal } from '../components';
import type { MediaItem, Rating } from '../types';
import { tintTile } from './logo-gradient';
import { useTitleLogo } from './title-logo';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement>;

export function Button({ variant = 'glass', small = false, overArt = false, className = '', type = 'button', ...props }: ButtonProps & { variant?: 'primary' | 'glass' | 'plain'; small?: boolean; overArt?: boolean }) {
  const classes = ['tp-btn', variant === 'plain' ? '' : variant, small ? 'small' : '', overArt ? 'over-art' : '', className].filter(Boolean).join(' ');
  return <button type={type} className={classes} {...props} />;
}

export function RoundButton({ label, variant = 'glass', overArt = false, className = '', type = 'button', children, ...props }: Omit<ButtonProps, 'aria-label'> & { label: string; variant?: 'primary' | 'glass'; overArt?: boolean; children: ReactNode }) {
  return <button type={type} aria-label={label} title={label} className={['tp-btn', 'tp-round', variant, overArt ? 'over-art' : '', className].filter(Boolean).join(' ')} {...props}>{children}</button>;
}

export function SegmentedControl<T extends string>({ label, value, options, onChange, disabled = false, className = '' }: {
  label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (value: T) => void; disabled?: boolean; className?: string;
}) {
  return <div className={`tp-seg ${className}`} role="radiogroup" aria-label={label}>
    {options.map(option => <button key={option.value} type="button" role="radio" aria-checked={option.value === value} disabled={disabled} onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>;
}

export function Switch({ checked, onChange, label, disabled = false, describedBy }: { checked: boolean; onChange: (checked: boolean) => void; label: string; disabled?: boolean; describedBy?: string }) {
  return <button type="button" className="tp-switch" role="switch" aria-checked={checked} aria-label={label} aria-describedby={describedBy} disabled={disabled} onClick={() => onChange(!checked)} />;
}

export function Sheet({ title, onClose, leading, trailing, nav, children, className = '' }: { title: string; onClose: () => void; leading?: ReactNode; trailing?: ReactNode; nav?: ReactNode; children: ReactNode; className?: string }) {
  return <Modal title={title} onClose={onClose} className={`tp tp-sheet ${className}`} header={<header className={`tp-sheet-head${leading || trailing ? ' wide-actions' : ''}`}>
    {leading ?? <button type="button" className="tp-sheet-x" aria-label="Close" onClick={onClose}><X aria-hidden="true" /></button>}
    <h2>{title}</h2>
    <span>{trailing}</span>
  </header>}>
    {nav}
    <div className="tp-sheet-body">{children}</div>
  </Modal>;
}

export function TitleArt({ title, subtitle, className = '', item }: { title: string; subtitle?: string; className?: string; item?: MediaItem }) {
  const length = Array.from(title).length;
  const { logo, pending } = useTitleLogo(item);
  const [broken, setBroken] = useState('');
  const showLogo = !!logo && broken !== logo;
  return <div className={className}>
    {showLogo ? <img key={logo} className="tp-titlelogo" src={logo} alt={title} data-loading="" onLoad={event => event.currentTarget.removeAttribute('data-loading')} onError={() => setBroken(logo!)} />
      : <div className={`tp-titleart title${length > 48 ? ' xlong' : length > 22 ? ' long' : ''}${pending ? ' is-pending' : ''}`}>{title}</div>}
    {subtitle && <div className="subtitle">{subtitle}</div>}
  </div>;
}

const rateLabel: Record<Rating['source'], string> = { tmdb: 'TMDB', imdb: 'IMDb', rt: 'RT', 'rt-audience': 'RT audience', score: '' };
function RateMark({ source }: { source: Rating['source'] }) {
  if (source === 'tmdb') return <i className="mk-tmdb" aria-hidden="true">TMDB</i>;
  if (source === 'imdb') return <i className="mk-imdb" aria-hidden="true">IMDb</i>;
  if (source === 'rt') return <svg className="mk-ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="13.6" r="8.6" fill="#e8402a" /><path d="M12 6.2c-1-1.6-2.7-2.2-4.3-1.6 1.2.4 2 1.1 2.4 2-1.6-.3-3 .3-3.8 1.5 1.5-.3 2.8 0 3.8.7-.6.9-.7 2-.3 3 .7-1 1.4-1.6 2.2-1.9.8.3 1.5.9 2.2 1.9.4-1 .3-2.1-.3-3 1-.7 2.3-1 3.8-.7-.8-1.2-2.2-1.8-3.8-1.5.4-.9 1.2-1.6 2.4-2-1.6-.6-3.3 0-4.3 1.6Z" fill="#3f9b3f" /></svg>;
  if (source === 'rt-audience') return <svg className="mk-ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="7" r="3.2" fill="#f6d45a" /><circle cx="12" cy="5.6" r="3.4" fill="#fbe27d" /><circle cx="16" cy="7" r="3.2" fill="#f6d45a" /><path d="M5 9h14l-1.6 12.2a1 1 0 0 1-1 .8H7.6a1 1 0 0 1-1-.8Z" fill="#fff" /><path d="M7.3 9h2.2l.6 13H8.6Zm4.1 0h2.2l-.4 13h-1.4Zm4.1 0h2.2l-1.6 12.4-1.1.6Z" fill="#e3312d" /></svg>;
  return <i className="mk-star" aria-hidden="true">★</i>;
}

export function RatingChips({ ratings }: { ratings?: Rating[] }) {
  if (!ratings?.length) return null;
  return <div className="tp-rates">{ratings.map((r, index) => <span key={index} className={`tp-rate ${r.source}`} aria-label={`${rateLabel[r.source] || 'Rating'} ${r.value}`}>
    <RateMark source={r.source} />{r.value}
  </span>)}</div>;
}

const initials = (text: string) => text.split(/\s+/).filter(Boolean).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase();

export function Thumb({ src: first, fallback, title, format = 'landscape', art, logoFor, progress, star, topRight, children }: {
  src?: string; title: string;
  fallback?: string; format?: 'landscape' | 'poster' | 'logo'; art?: string; progress?: number; star?: string; topRight?: ReactNode; children?: ReactNode;
  logoFor?: MediaItem;
}) {
  const [failed, setFailed] = useState<string[]>([]);
  const src = [first, fallback].find(candidate => candidate && !failed.includes(candidate));
  const { logo, pending } = useTitleLogo(art ? logoFor : undefined);
  const [brokenLogo, setBrokenLogo] = useState('');
  const showLogo = !!logo && brokenLogo !== logo;
  const showImage = !!src;
  const showShade = showImage && (!!art || progress !== undefined);
  return <div className={`tp-thumb${format === 'landscape' ? '' : ` ${format}`}`}>
    {showImage ? <img key={src} src={src} alt="" loading="lazy" data-loading="" onLoad={event => { event.currentTarget.removeAttribute('data-loading'); if (format === 'logo') tintTile(event.currentTarget); }} onError={() => setFailed(list => [...list, src!])} /> : !art && <span className="initials" aria-hidden="true">{initials(title)}</span>}
    {showShade && <div className="shade" />}
    {star && <span className="tp-star" aria-label={`Rating ${star}`}><i aria-hidden="true">★</i>{star}</span>}
    {topRight && <div className="corner-r">{topRight}</div>}
    {art && (showLogo ? <img key={logo} className="art-logo" src={logo} alt="" aria-hidden="true" data-loading="" onLoad={event => event.currentTarget.removeAttribute('data-loading')} onError={() => setBrokenLogo(logo!)} />
      : <div className={`art${pending ? ' is-pending' : ''}`} aria-hidden="true">{art}</div>)}
    {progress !== undefined && <div className="tp-bar" role="progressbar" aria-label="Watched" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)}><i style={{ width: `${Math.min(100, Math.max(0, progress))}%` }} /></div>}
    {children}
  </div>;
}

export function MediaTile({ heading, caption, onClick, disabled, rank, label, ...thumb }: Parameters<typeof Thumb>[0] & { heading?: string; caption?: string; onClick: () => void; disabled?: boolean; rank?: number; label?: string }) {
  const text = (heading || caption) && <span className="tp-cardtext">{heading && <b>{heading}</b>}{caption && <span>{caption}</span>}</span>;
  return <button type="button" className="tp-card" onClick={onClick} disabled={disabled} aria-label={label}>
    <Thumb {...thumb} />
    {rank ? <span className="tp-rank"><b>{rank}</b>{text}</span> : text}
  </button>;
}
