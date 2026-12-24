import { useSyncExternalStore } from 'react';
import { readScreenPreferences, SCREEN_PREFERENCES_CHANGE, writeScreenPreferences, type ScreenPreferences } from './screen-preferences';

function subscribe(notify: () => void) {
  window.addEventListener('storage', notify);
  window.addEventListener(SCREEN_PREFERENCES_CHANGE, notify);
  return () => { window.removeEventListener('storage', notify); window.removeEventListener(SCREEN_PREFERENCES_CHANGE, notify); };
}

export default function useScreenPreferences(): [ScreenPreferences, (change: Partial<ScreenPreferences>) => void] {
  return [useSyncExternalStore(subscribe, () => readScreenPreferences()), writeScreenPreferences];
}
