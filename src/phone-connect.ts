export type SourceType = "xtream" | "m3u" | "plex" | "jellyfin" | "emby" | "silo" | "channels";
export type Field = { key: string; label: string; type?: "url" | "text" | "password"; placeholder?: string; optional?: boolean; autoComplete?: string };

export const SOURCE_ORDER: SourceType[] = ["xtream", "m3u", "plex", "jellyfin", "emby", "silo", "channels"];
export const SOURCE_LABEL: Record<SourceType, string> = { xtream: "IPTV", m3u: "M3U", plex: "Plex", jellyfin: "Jellyfin", emby: "Emby", silo: "Silo", channels: "Channels" };
export const SOURCE_NAME: Record<SourceType, string> = { xtream: "IPTV login", m3u: "M3U playlist", plex: "Plex", jellyfin: "Jellyfin", emby: "Emby", silo: "Silo", channels: "Channels DVR" };

const name: Field = { key: "name", label: "Name in TesPlay (optional)", optional: true };
const mediaServer = (title: string): Field[] => [
  { key: "url", label: "Server address", type: "url", placeholder: "http://192.168.1.20:8096" },
  { key: "username", label: "Username", autoComplete: "username" },
  { key: "password", label: "Password", type: "password", optional: true, autoComplete: "current-password" },
  { ...name, placeholder: title },
];
export const FIELDS: Record<SourceType, Field[]> = {
  xtream: [
    { key: "url", label: "Server address", type: "url", placeholder: "http://line.example.tv:8080" },
    { key: "username", label: "Username", autoComplete: "username" },
    { key: "password", label: "Password", type: "password", autoComplete: "current-password" },
    { ...name, placeholder: "Home IPTV" },
  ],
  m3u: [{ key: "url", label: "Playlist link", type: "url", placeholder: "https://example.com/playlist.m3u" }, { ...name, placeholder: "My playlist" }],
  plex: [
    { key: "url", label: "Server address", type: "url", placeholder: "http://192.168.1.20:32400" },
    { key: "token", label: "Plex token", type: "password" },
    { ...name, placeholder: "Plex" },
  ],
  jellyfin: mediaServer("Jellyfin"),
  emby: mediaServer("Emby"),
  silo: mediaServer("Silo"),
  channels: [{ key: "url", label: "Server address", type: "url", placeholder: "http://192.168.1.10:8089" }, { ...name, placeholder: "Channels DVR" }],
};

const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export function normalizeCode(value: string | null | undefined): string | null {
  const code = (value || "").toUpperCase().replace(/[\s-]/g, "");
  return code.length === 8 && [...code].every(c => ALPHABET.includes(c)) ? code : null;
}
export const formatCode = (code: string) => `${code.slice(0, 4)} ${code.slice(4)}`;

export function isWebAddress(value: string): boolean {
  try { return ["http:", "https:"].includes(new URL(value.trim()).protocol); } catch { return false; }
}
export function hostOf(value: string): string {
  try { return new URL(value.trim()).host; } catch { return ""; }
}

export function buildSubmission(type: SourceType, values: Record<string, string>, fields = FIELDS[type]):
  { error: string } | { config: Record<string, string>; name?: string } {
  const config: Record<string, string> = {};
  let label: string | undefined;
  for (const field of fields) {
    const value = (values[field.key] || "").trim();
    if (!value) {
      if (!field.optional) return { error: `Enter the ${field.label.toLowerCase()}.` };
      continue;
    }
    if (value.length > 2048) return { error: `The ${field.label.toLowerCase()} is too long.` };
    if (field.key === "name") label = value;
    else config[field.key] = value;
  }
  if (!isWebAddress(config.url || "")) return { error: "Enter an address that starts with http:// or https://." };
  return label ? { config, name: label } : { config };
}

export type Refusal = "gone" | "owner" | "limited";
export function refusalFor(status: number | undefined): Refusal | null {
  return status === 410 ? "gone" : status === 403 ? "owner" : status === 429 ? "limited" : null;
}

export function passwordProblem(current: string, next: string, repeat: string): string | null {
  if (!current) return "Enter your current password.";
  if (next.length < 12) return "Use at least 12 characters for the new password.";
  if (next.length > 256) return "Use at most 256 characters for the new password.";
  if (next === current) return "Choose a new password that differs from your current one.";
  if (next !== repeat) return "The new passwords don't match.";
  return null;
}
