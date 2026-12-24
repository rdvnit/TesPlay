export type HomeLayout = { order: string[]; hidden: string[] };
type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>;
const storageKey = (identity: string) => `tesplay:home-layout:${identity}`;
const strings = (value: unknown) => Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : [];

export function readHomeLayout(identity: string, storage: Pick<Storage, 'getItem'> | undefined): HomeLayout {
  try {
    const value = JSON.parse(storage?.getItem(storageKey(identity)) || 'null');
    return { order: strings(value?.order), hidden: strings(value?.hidden) };
  } catch { return { order: [], hidden: [] }; }
}

export function writeHomeLayout(identity: string, shown: HomeLayout, shownIds: string[], storage: Storage | undefined): HomeLayout {
  const previous = readHomeLayout(identity, storage), absent = (id: string) => !shownIds.includes(id);
  const next = { order: [...shown.order, ...previous.order.filter(absent)], hidden: [...shown.hidden, ...previous.hidden.filter(absent)] };
  try { storage?.setItem(storageKey(identity), JSON.stringify(next)); } catch {}
  return next;
}

export function resetHomeLayout(identity: string, storage: Pick<Storage, 'removeItem'> | undefined) {
  try { storage?.removeItem(storageKey(identity)); } catch {}
}

export function orderRows(defaults: string[], order: string[]): string[] {
  const result = order.filter((id, index) => defaults.includes(id) && order.indexOf(id) === index);
  defaults.forEach((id, index) => {
    if (result.includes(id)) return;
    const before = defaults.slice(0, index).reverse().find(other => result.includes(other));
    result.splice(before ? result.indexOf(before) + 1 : 0, 0, id);
  });
  return result;
}

export function moveRow(order: string[], id: string, delta: -1 | 1): string[] {
  const from = order.indexOf(id), to = from + delta;
  if (from < 0 || to < 0 || to >= order.length) return order;
  const next = [...order];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}
