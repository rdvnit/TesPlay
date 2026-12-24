export const mediaServerNames: Record<string, string> = { plex: 'Plex', jellyfin: 'Jellyfin', emby: 'Emby', silo: 'Silo' };
export const serverQuality = (provider?: string) => !!provider && Object.hasOwn(mediaServerNames, provider);
