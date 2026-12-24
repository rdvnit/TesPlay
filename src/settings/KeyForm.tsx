import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { CircleAlert, CircleCheck, LoaderCircle } from 'lucide-react';
import { errorMessage } from '../api';
import { MiniButton, Row } from './rows';

export type KeyField = { name: string; label: string; min?: number; secret?: boolean };
type Values = Record<string, string>;
type Result = { state: 'idle' | 'testing' | 'saving' | 'works' } | { state: 'failed'; message: string };

function KeyForm({ fields, works, onTest, onSave }: { fields: KeyField[]; works: string; onTest: (values: Values) => Promise<unknown>; onSave: (values: Values) => Promise<unknown> }) {
  const [values, setValues] = useState<Values>({}), [result, setResult] = useState<Result>({ state: 'idle' });
  const busy = result.state === 'testing' || result.state === 'saving', ready = fields.every(({ name, min = 1 }) => (values[name] ?? '').trim().length >= min);
  const passed = result.state === 'works' || result.state === 'saving';
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !ready) return;
    setResult({ state: passed ? 'saving' : 'testing' });
    try {
      await (passed ? onSave(values) : onTest(values));
      if (!passed) setResult({ state: 'works' });
    } catch (e) { setResult({ state: 'failed', message: errorMessage(e) }); }
  }
  return <form className={`tp-li st-key${passed ? ' is-ok' : result.state === 'failed' ? ' is-bad' : ''}`} onSubmit={event => void submit(event)}>
    <div className="st-keyrow">
      {fields.map(({ name, label, secret = true }) => <input key={name} className="tp-input" type={secret ? 'password' : 'text'} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder={label} aria-label={label}
        aria-invalid={result.state === 'failed'} readOnly={busy} value={values[name] ?? ''} onChange={e => { setValues({ ...values, [name]: e.target.value }); setResult({ state: 'idle' }); }} />)}
      <MiniButton type="submit" disabled={busy || !ready}>{busy && <LoaderCircle className="spin" aria-hidden="true" />}{passed ? 'Save' : 'Test'}</MiniButton>
    </div>
    <p className="st-keynote" role="status">
      {passed && <><CircleCheck aria-hidden="true" />{works}</>}
      {result.state === 'failed' && <><CircleAlert aria-hidden="true" />{result.message}</>}
    </p>
  </form>;
}

export function KeyRow({ title, saved, empty, icon, fields, works, add = 'Add', busy, onTest, onSave, onRemove }: {
  title: string; saved?: ReactNode; empty: ReactNode; icon: ReactNode; fields: KeyField[]; works: string; add?: string; busy: boolean;
  onTest: (values: Values) => Promise<unknown>; onSave: (values: Values) => Promise<unknown>; onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);
  return <>
    <Row title={title} sub={saved ?? empty} leading={<span className="st-icon" aria-hidden="true">{icon}</span>}>
      <span className="st-rowactions">
        <MiniButton aria-expanded={open} aria-label={`${open ? 'Cancel changing' : saved ? 'Replace' : add} ${title}`} disabled={busy} onClick={() => setOpen(!open)}>{open ? 'Cancel' : saved ? 'Replace' : add}</MiniButton>
        {saved && <MiniButton aria-label={`Remove ${title}`} disabled={busy} onClick={() => { setOpen(false); onRemove(); }}>Remove</MiniButton>}
      </span>
    </Row>
    {open && <KeyForm fields={fields} works={works} onTest={onTest} onSave={async values => { await onSave(values); setOpen(false); }} />}
  </>;
}
