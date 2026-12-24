import { useCallback, useSyncExternalStore } from 'react';
import { readThemeChoice, THEME_KEY, type Theme, type ThemeChoice } from './theme';

const CHANGE = 'tesplay:theme-change';
let chosen: ThemeChoice | null = null;
const lightQuery = () => window.matchMedia('(prefers-color-scheme: light)');
function storage() { try { return window.localStorage; } catch { return undefined; } }
function subscribe(notify: () => void) {
  const query = lightQuery();
  const fromOtherTab = () => { chosen = null; notify(); };
  window.addEventListener('storage', fromOtherTab);
  window.addEventListener(CHANGE, notify);
  query.addEventListener('change', notify);
  return () => { window.removeEventListener('storage', fromOtherTab); window.removeEventListener(CHANGE, notify); query.removeEventListener('change', notify); };
}

export default function useTheme(): { choice: ThemeChoice; theme: Theme; setChoice: (choice: ThemeChoice) => void } {
  const choice = useSyncExternalStore(subscribe, () => chosen ?? readThemeChoice(storage()));
  const setChoice = useCallback((next: ThemeChoice) => {
    chosen = next;
    try { storage()?.setItem(THEME_KEY, next); } catch {}
    window.dispatchEvent(new Event(CHANGE));
  }, []);
  return { choice, theme: 'dark', setChoice };
}
