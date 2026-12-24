import { lazy } from 'react';
import type { ComponentType } from 'react';

export function lazyPage<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  let ready: { default: T } | undefined, pending: Promise<{ default: T }> | undefined;
  const preload = () => pending ??= load().then(module => ready = module, error => { pending = undefined; throw error; });
  const sync = (module: { default: T }) => ({ then: (resolve: (value: { default: T }) => void) => resolve(module) }) as unknown as Promise<{ default: T }>;
  return Object.assign(lazy(() => ready ? sync(ready) : preload()), { preload });
}

export function preloadWhenIdle(loads: (() => Promise<unknown>)[], delay: number): () => void {
  let timer = 0, idle = 0;
  const next = (index: number) => {
    if (index >= loads.length) return;
    const run = () => { void loads[index]().catch(() => {}).then(() => { if (timer >= 0) next(index + 1); }); };
    if ('requestIdleCallback' in window) idle = requestIdleCallback(run, { timeout: 3000 }); else timer = globalThis.setTimeout(run, 200) as unknown as number;
  };
  timer = window.setTimeout(() => next(0), delay);
  return () => { clearTimeout(timer); if (idle) cancelIdleCallback(idle); timer = -1; };
}
