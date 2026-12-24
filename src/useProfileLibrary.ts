import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api } from './api';
import { blankLibrary, createLibraryIdentity, ProfileLibrary } from './profile-library';
import type { Connection, Library } from './types';

export default function useProfileLibrary({ userId, profileId, connections, onToast, loaded }: {
  userId?: string | null;
  profileId?: string | null;
  connections: Connection[];
  onToast: (message: string) => void;
  loaded?: Library;
}) {
  const connectionsRef = useRef(connections);
  const toastRef = useRef(onToast);
  const user = userId || null;
  const profile = profileId || null;
  const [storedIdentity, setIdentity] = useState(() => createLibraryIdentity(user, profile));
  const [controller] = useState(() => new ProfileLibrary({
    request: api,
    connections: () => connectionsRef.current,
    onToast: message => toastRef.current(message),
    loaded: loaded && user ? { identity: storedIdentity, value: loaded } : undefined,
  }));
  let identity = storedIdentity;
  if (identity.userId !== user || identity.profileId !== profile) {
    identity = createLibraryIdentity(user, profile, identity);
    setIdentity(identity);
  }
  useLayoutEffect(() => {
    connectionsRef.current = connections;
    toastRef.current = onToast;
    controller.setIdentity(identity);
  }, [controller, identity, connections, onToast]);
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  return {
    library: snapshot.identity === identity ? snapshot.value : blankLibrary,
    libraryIdentity: identity,
    loadLibrary: controller.load,
    favorite: controller.favorite,
    star: controller.star,
    updateQueue: controller.updateQueue,
    saveLibraryProgress: controller.saveProgress,
  };
}
