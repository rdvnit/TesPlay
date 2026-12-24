import { legacyYouTubeShortsKey } from './account-preferences';
import type { Auth, Connection, Library, Preferences } from './types';

export type ShellAnswers = { auth: Auth; connections?: Connection[]; library?: Library; preferences?: Preferences };
const legacyChoiceWaits = () => { try { return localStorage.getItem(legacyYouTubeShortsKey) !== null; } catch { return true; } };
let answers: ShellAnswers | null = null;

export async function readShellAnswers(): Promise<void> {
  const early = globalThis.window?.tesplayEarly;
  if (!early) return;
  const read = async <T>(path: string) => {
    try { return await (await early[path])?.clone().json() as T | undefined; } catch { return undefined; }
  };
  let library: Library | undefined, settings: { preferences: Preferences } | undefined;
  const rest = Promise.all([read<Library>('/library/state').then(value => { library = value; }), read<{ preferences: Preferences }>('/settings').then(value => { settings = value; })]);
  const [auth, connections] = await Promise.all([read<Auth>('/auth/status'), read<{ connections: Connection[] }>('/connections')]);
  await Promise.race([rest, new Promise(resolve => setTimeout(resolve, 40))]);
  if (auth && window.tesplayEarly === early && '/auth/status' in early)
    answers = auth.user ? { auth, connections: connections?.connections, library, preferences: settings?.preferences.hideYouTubeShorts === undefined && legacyChoiceWaits() ? undefined : settings?.preferences } : { auth };
}

export function takeShellAnswers(): ShellAnswers | null {
  const value = answers, early = globalThis.window?.tesplayEarly;
  answers = null;
  if (!value || !early || performance.now() >= 15_000) return null;
  delete early['/auth/status'];
  if (value.connections) delete early['/connections'];
  if (value.library) delete early['/library/state'];
  return value;
}
