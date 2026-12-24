type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const local = (): Store | undefined => { try { return globalThis.localStorage; } catch { return undefined; } };
const session = (): Store | undefined => { try { return globalThis.sessionStorage; } catch { return undefined; } };
const key = (userId: string) => `tesplay:startup-profile:${userId}`;
const ASKED = 'tesplay:profile-asked';

export function readStartupProfile(userId: string, storage = local()): string {
  try { return storage?.getItem(key(userId)) || ''; } catch { return ''; }
}
export function writeStartupProfile(userId: string, profileId: string, storage = local()) {
  try { if (profileId) storage?.setItem(key(userId), profileId); else storage?.removeItem(key(userId)); } catch {}
}
export function firstAskThisSession(userId: string, storage = session()): boolean {
  try {
    if (storage?.getItem(ASKED) === userId) return false;
    storage?.setItem(ASKED, userId);
  } catch {}
  return true;
}
