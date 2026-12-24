import { useId } from 'react';
import type { ReactNode } from 'react';
import { Check, ChevronRight, ChevronsUpDown } from 'lucide-react';
import { Switch } from '../design/ui';

export function Group({ title, foot, children, role }: { title: string; foot?: ReactNode; children: ReactNode; role?: 'radiogroup' }) {
  const id = useId();
  return <section className="tp-group" aria-labelledby={id}>
    <h2 className="eyebrow" id={id}>{title}</h2>
    <div className="tp-list" role={role} aria-labelledby={role ? id : undefined}>{children}</div>
    {foot && <p className="st-foot">{foot}</p>}
  </section>;
}

const Text = ({ title, sub }: { title: ReactNode; sub?: ReactNode }) => <span className="grow"><b>{title}</b>{sub && <span>{sub}</span>}</span>;

export function SwitchRow({ title, sub, leading, checked, onChange, disabled, label }: { title: string; sub?: ReactNode; leading?: ReactNode; checked: boolean; onChange: (value: boolean) => void; disabled?: boolean; label?: string }) {
  return <div className="tp-li">{leading}<Text title={title} sub={sub} /><Switch checked={checked} onChange={onChange} disabled={disabled} label={label || title} /></div>;
}

export function SelectRow<T extends string>({ title, sub, leading, value, options, onChange, disabled }: { title: string; sub?: ReactNode; leading?: ReactNode; value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void; disabled?: boolean }) {
  const id = useId();
  return <div className="tp-li st-select">
    {leading}
    <label htmlFor={id} className="grow"><b>{title}</b>{sub && <span>{sub}</span>}</label>
    <span className="st-pill"><select id={id} value={value} disabled={disabled} onChange={e => onChange(e.target.value as T)}>
      {options.map(([option, label]) => <option key={option} value={option}>{label}</option>)}
    </select>{options.find(([option]) => option === value)?.[1]}<ChevronsUpDown aria-hidden="true" /></span>
  </div>;
}

export function RadioRow({ title, sub, leading, checked, onSelect, disabled }: { title: ReactNode; sub?: ReactNode; leading?: ReactNode; checked: boolean; onSelect: () => void; disabled?: boolean }) {
  return <button type="button" className="tp-li" role="radio" aria-checked={checked} disabled={disabled} onClick={onSelect}>
    {leading}<Text title={title} sub={sub} />{checked && <Check className="tp-check" aria-hidden="true" />}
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

export function countdown(seconds: number) {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
