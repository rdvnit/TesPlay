import { useState } from 'react';
import { Check, ChevronDown, ChevronUp } from 'lucide-react';
import { Button, Sheet, Switch } from './design/ui';
import { moveRow, orderRows } from './home-layout';
import type { HomeLayout } from './home-layout';
import './home-customize.css';

export type HomeRowChoice = { id: string; title: string; description: string };

export default function HomeCustomize({ rows, layout, onSave, onClose }: { rows: HomeRowChoice[]; layout: HomeLayout; onSave: (layout: HomeLayout) => void; onClose: () => void }) {
  const ids = rows.map(row => row.id);
  const [order, setOrder] = useState(() => orderRows(ids, layout.order));
  const [hidden, setHidden] = useState(() => new Set(layout.hidden.filter(id => ids.includes(id))));
  const byId = new Map(rows.map(row => [row.id, row]));
  const shownOrder = order.filter(id => byId.has(id));
  const done = <button type="button" className="he-done" aria-label="Done" onClick={() => onSave({ order, hidden: [...hidden] })}><Check aria-hidden="true" /></button>;
  return <Sheet title="Customize Home" onClose={onClose} className="he-sheet" leading={<Button small onClick={onClose}>Cancel</Button>} trailing={done}>
    <p className="he-intro">Turn rows on or off. Use the arrows to change the order.</p>
    <div className="tp-list">
      {shownOrder.map((id, index) => {
        const row = byId.get(id)!, shown = !hidden.has(id);
        return <div className="tp-li he-li" key={id}>
          <span className="he-move">
            <button type="button" aria-label={`Move ${row.title} up`} disabled={index === 0} onClick={() => setOrder(value => moveRow(value, id, -1))}><ChevronUp aria-hidden="true" /></button>
            <button type="button" aria-label={`Move ${row.title} down`} disabled={index === shownOrder.length - 1} onClick={() => setOrder(value => moveRow(value, id, 1))}><ChevronDown aria-hidden="true" /></button>
          </span>
          <span className="grow"><b>{row.title}</b><span>{row.description}</span></span>
          <Switch checked={shown} label={`Show ${row.title} on Home`} onChange={on => setHidden(value => { const next = new Set(value); if (on) next.delete(id); else next.add(id); return next; })} />
        </div>;
      })}
    </div>
    <div className="he-foot"><button type="button" className="he-reset" onClick={() => { setOrder(ids); setHidden(new Set()); }}>Reset to default</button></div>
  </Sheet>;
}
