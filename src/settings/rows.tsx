import { useId } from 'react';
import type { ReactNode } from 'react';
import { Check, ChevronLeft, ChevronRight, ChevronsUpDown } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Switch } from '../design/ui';

export function Group({ title, note, foot, children, role }: { title: string; note?: string; foot?: ReactNode; children: ReactNode; role?: 'radiogroup' }) {
  const id = useId(), heading = <h2 className="eyebrow" id={id}>{title}</h2>;
  return <section className="tp-group" aria-labelledby={id}>
    {note ? <div className="st-grouphead">{heading}<span>{note}</span></div> : heading}
    <div className="tp-list" role={role} aria-labelledby={role ? id : undefined}>{children}</div>
    {foot && <p className="st-foot">{foot}</p>}
  </section>;
}

const Heading = ({ title, tag }: { title: ReactNode; tag?: string }) => <b>{title}{tag && <> <span className="st-tag st-rec">{tag}</span></>}</b>;
const Text = ({ title, tag, sub }: { title: ReactNode; tag?: string; sub?: ReactNode }) => <span className="grow"><Heading title={title} tag={tag} />{sub && <span>{sub}</span>}</span>;

export const IconMark = ({ icon: Glyph }: { icon: LucideIcon }) => <span className="st-icon" aria-hidden="true"><Glyph /></span>;
export const PageError = ({ children }: { children?: ReactNode }) => children ? <p className="form-error" role="alert">{children}</p> : null;
export const BackButton = ({ label, onClick }: { label: string; onClick: () => void }) => <button type="button" className="st-back" onClick={onClick}><ChevronLeft aria-hidden="true" />{label}</button>;

export function SwitchRow({ title, tag, sub, leading, checked, onChange, disabled, label }: { title: string; tag?: string; sub?: ReactNode; leading?: ReactNode; checked: boolean; onChange: (value: boolean) => void; disabled?: boolean; label?: string }) {
  return <div className="tp-li">{leading}<Text title={title} tag={tag} sub={sub} /><Switch checked={checked} onChange={onChange} disabled={disabled} label={label || title} /></div>;
}

export function SelectRow<T extends string>({ title, tag, sub, leading, value, options, onChange, disabled }: { title: string; tag?: string; sub?: ReactNode; leading?: ReactNode; value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void; disabled?: boolean }) {
  const id = useId();
  return <div className="tp-li st-select">
    {leading}
    <label htmlFor={id} className="grow"><Heading title={title} tag={tag} />{sub && <span>{sub}</span>}</label>
    <span className="st-pill"><select id={id} value={value} disabled={disabled} onChange={e => onChange(e.target.value as T)}>
      {options.map(([option, label]) => <option key={option} value={option}>{label}</option>)}
    </select>{options.find(([option]) => option === value)?.[1]}<ChevronsUpDown aria-hidden="true" /></span>
  </div>;
}

export function RadioRow({ title, tag, sub, leading, checked, onSelect, disabled }: { title: ReactNode; tag?: string; sub?: ReactNode; leading?: ReactNode; checked: boolean; onSelect: () => void; disabled?: boolean }) {
  return <button type="button" className="tp-li" role="radio" aria-checked={checked} disabled={disabled} onClick={onSelect}>
    {leading}<Text title={title} tag={tag} sub={sub} />{checked && <Check className="tp-check" aria-hidden="true" />}
  </button>;
}

export function LinkRow({ title, sub, value, onClick, leading, disabled, danger }: { title: string; sub?: ReactNode; value?: ReactNode; onClick: () => void; leading?: ReactNode; disabled?: boolean; danger?: boolean }) {
  return <button type="button" className={`tp-li${danger ? ' st-danger' : ''}`} disabled={disabled} onClick={onClick}>
    {leading}<Text title={title} sub={sub} />{value && <span className="val">{value}</span>}<ChevronRight className="tp-chev" aria-hidden="true" />
  </button>;
}

export function Row({ title, sub, leading, children }: { title: ReactNode; sub?: ReactNode; leading?: ReactNode; children?: ReactNode }) {
  return <div className="tp-li">{leading}<Text title={title} sub={sub} />{children}</div>;
}

export function MiniButton({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className="st-mini" {...props}>{children}</button>;
}

export function StepButton({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className="st-round" {...props}>{children}</button>;
}

export function countdown(seconds: number) {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
