import { useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../api';
import type { Auth, PlayerPreferences } from '../types';
import { defaultPlayerPreferences } from '../player-preferences';

export default function usePlayerPreferences(auth: Auth) {
  const [saved, setSaved] = useState<PlayerPreferences | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const identity = `${auth.user?.id}:${auth.activeProfileId}`, current = useRef(identity);
  current.current = identity;
  useEffect(() => {
    const controller = new AbortController();
    setSaved(null); setError('');
    void api<PlayerPreferences>('/player/preferences', undefined, undefined, controller.signal).then(setSaved).catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); });
    return () => controller.abort();
  }, [identity]);
  async function save(patch: Partial<PlayerPreferences>) {
    const requested = identity;
    setBusy(true); setError('');
    try { const next = await api<PlayerPreferences>('/player/preferences', patch, 'PATCH'); if (current.current === requested) setSaved(next); }
    catch (e) { if (current.current === requested) setError(errorMessage(e)); }
    finally { setBusy(false); }
  }
  return { values: saved || defaultPlayerPreferences, disabled: !saved || busy, error, save };
}
