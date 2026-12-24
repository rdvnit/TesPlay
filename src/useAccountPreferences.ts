import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { AccountPreferencesController, defaultAccountPreferences } from './account-preferences';
import type { PreferencesSnapshot } from './account-preferences';
import type { Preferences } from './types';

export default function useAccountPreferences({ userId, canWrite, onError, loaded }: {
  userId?: string; canWrite: boolean; onError: (reason: unknown) => void; loaded?: Preferences;
}) {
  const [snapshot, setSnapshot] = useState<PreferencesSnapshot>(() => loaded ? { preferences: { ...defaultAccountPreferences, ...loaded }, ready: true, busy: false } : { preferences: defaultAccountPreferences, ready: false, busy: !!userId });
  const [loadedAccount, setLoadedAccount] = useState(loaded && userId);
  const first = useRef(loaded);
  const controller = useMemo(() => new AccountPreferencesController({
    request: api, publish: setSnapshot, onError, storage: () => localStorage,
  }), [onError]);
  useLayoutEffect(() => {
    setLoadedAccount(userId);
    const context = controller.activate(userId, canWrite, first.current);
    first.current = undefined;
    return () => controller.deactivate(context);
  }, [controller, userId, canWrite]);
  useEffect(() => { void controller.load(); }, [controller, userId, canWrite]);
  const reloadPreferences = useCallback(() => controller.load(), [controller]);
  const updatePreferences = useCallback((value: Partial<Preferences>) => controller.update(value), [controller]);
  const current = loadedAccount === userId ? snapshot : { preferences: defaultAccountPreferences, ready: false, busy: !!userId };
  return { ...current, reloadPreferences, updatePreferences };
}
