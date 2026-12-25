import { useEffect, useState } from 'react';
import { api, errorMessage } from '../api';
import { saveScreenSettings } from '../screen-capabilities';
import type { ScreenSettings } from '../screen-capabilities';

export default function useScreenSettings() {
  const [screen, setScreen] = useState<ScreenSettings | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void api<ScreenSettings>('/processing/screen', undefined, undefined, controller.signal).then(setScreen).catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); });
    return () => controller.abort();
  }, []);
  async function save(patch: Partial<Pick<ScreenSettings, 'route' | 'screenProfile'>>) {
    setBusy(true); setError('');
    try { setScreen(await saveScreenSettings(patch)); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  return { screen, disabled: !screen || busy, error, save };
}
