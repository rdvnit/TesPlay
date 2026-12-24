export class AccessSessionExpiredError extends Error {
  constructor() {
    super("Your Cloudflare screen sign-in expired. Reload TesPlay to sign in again; your library is saved.");
  }
}

export const tesPlayFetch: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href);
  const ownApi = url.origin === location.origin && url.pathname.startsWith('/api/');
  if (!ownApi) return fetch(input, init);
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  headers.set('X-Requested-With', 'XMLHttpRequest');
  const res = await fetch(input, { ...init, headers, redirect: 'manual' });
  if (res.type === 'opaqueredirect' || (res.status === 401 && !res.headers.get('content-type')?.includes('application/json')))
    throw new AccessSessionExpiredError();
  if (!res.ok && res.status !== 416 && /^\/api\/(?:v1\/)?media\//.test(url.pathname) && res.headers.get('content-type')?.includes('application/json')) {
    const text = await res.text().catch(() => '');
    try { const body = JSON.parse(text) as { error?: unknown }; if (typeof body?.error === 'string') lastMediaError = { at: Date.now(), message: body.error.slice(0, 300) }; } catch {}
    return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
  }
  return res;
};

declare global { interface Window { tesplayEarly?: Record<string, Promise<Response | null>> } }

let lastMediaError: { at: number; message: string } | null = null;
export function recentMediaError(maxAgeMs = 20_000): string | null {
  return lastMediaError && Date.now() - lastMediaError.at <= maxAgeMs ? lastMediaError.message : null;
}
export function clearMediaError(): void { lastMediaError = null; }

export class ApiError extends Error {
  constructor(message: string, public readonly status: number, public readonly code?:string) { super(message); }
}

async function earlyResponse(path: string, plainGet: boolean): Promise<Response | null> {
  const early = plainGet ? globalThis.window?.tesplayEarly : undefined, response = early?.[path];
  if (!early || !response) return null;
  delete early[path];
  return performance.now() < 15_000 ? response : null;
}

export async function api<T = Record<string, never>>(
  path: string,
  body?: unknown,
  method?: string,
  signal?: AbortSignal,
  keepalive = false,
): Promise<T> {
  const plainGet = body === undefined && !method;
  if (!plainGet && /^\/(?:auth|profiles)\//.test(path)) delete globalThis.window?.tesplayEarly;
  const res = await earlyResponse(path, plainGet) ?? await tesPlayFetch(`/api${path}`, {
    method: method || (body === undefined ? "GET" : "POST"),
    credentials: "same-origin",
    headers:
      body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
    keepalive,
  });
  const data = await res.json().catch(() => {
    if (!res.ok && res.status >= 500)
      throw new Error(`The TesPlay server is temporarily unavailable (${res.status}). Please try again in a moment.`);
    throw new Error("The server returned an unreadable response. Reload TesPlay and sign in again if requested.");
  });
  if (!res.ok) throw new ApiError(data.error || `Request failed (${res.status}).`, res.status, data.code);
  return data as T;
}
export function errorMessage(error: unknown) {
  return error instanceof Error
    ? error.message
    : "Something went wrong. Please try again.";
}
export function youtubeId(input: string) {
  if (/^[A-Za-z0-9_-]{11}$/.test(input.trim())) return input.trim();
  try {
    const u = new URL(input);
    if (u.hostname === "youtu.be")
      return u.pathname.slice(1).match(/^[A-Za-z0-9_-]{11}$/)?.[0];
    if (
      ["youtube.com", "www.youtube.com", "m.youtube.com", "www.youtube-nocookie.com", "youtube-nocookie.com"].includes(u.hostname)
    )
      return (u.searchParams.get("v") || u.pathname.split("/")[2] || "").match(
        /^[A-Za-z0-9_-]{11}$/,
      )?.[0];
  } catch {
  }
  return undefined;
}

export const changePassword = (currentPassword: string, newPassword: string) =>
  api<{ ok: true; signedOut: number }>("/account/password", { currentPassword, newPassword });

export type GoogleDeviceStart = { id: string; userCode: string; verificationUrl: string; qrUrl: string; interval: number; expiresAt: number };
export type GoogleDevicePoll =
  | { status: "pending"; interval: number }
  | { status: "denied" | "expired" }
  | { status: "ok"; youtube: boolean; auth: unknown };
export type GoogleLink = { accountId: string; email: string; linkedAt: string };

export const googleDevice = {
  enabled: () => api<{ enabled: boolean }>("/auth/google/device"),
  start: () => api<GoogleDeviceStart>("/auth/google/device/start", {}),
  poll: (id: string) => api<GoogleDevicePoll>("/auth/google/device/poll", { id }),
};
export type PublicConnectionRef = { id: string; type: string; name: string };
export type PhoneSourceType = "xtream" | "m3u" | "plex" | "jellyfin" | "emby" | "silo" | "channels";
export type SetupCodeStatus = { status: "waiting" | "expired" } | { status: "done"; connection: PublicConnectionRef };
export type PlexPhoneCheck =
  | { status: "pending" }
  | { status: "choose"; servers: { id: string; name: string }[] }
  | { status: "done"; connection: PublicConnectionRef };

export const setupCodes = {
  create: () => api<{ code: string; url: string; expiresAt: number; canAddConnections: boolean }>("/setup-codes", {}),
  status: (code: string) => api<SetupCodeStatus>(`/setup-codes/${encodeURIComponent(code)}`),
};
export const phoneSetup = {
  peek: (code: string) =>
    api<{ valid: true; expiresAt: number; canAddConnections: boolean; types: PhoneSourceType[]; plexSignIn: boolean; jellyfinQuickConnect: boolean; message?: string }>("/connect/peek", { code }),
  submit: (code: string, type: PhoneSourceType, config: Record<string, string>, name?: string) =>
    api<{ connection: PublicConnectionRef }>("/connect/submit", { code, type, config, ...(name ? { name } : {}) }),
  plexPin: (code: string) => api<{ url: string; expiresAt: number }>("/connect/plex/pin", { code }),
  plexCheck: (code: string) => api<PlexPhoneCheck>("/connect/plex/check", { code }),
  plexServer: (code: string, serverId: string) =>
    api<{ status: "done"; connection: PublicConnectionRef }>("/connect/plex/server", { code, serverId }),
  jellyfinQuickConnect: (code: string, url: string) =>
    api<{ code: string; expiresAt: number }>("/connect/jellyfin/quickconnect", { code, url }),
  jellyfinCheck: (code: string) =>
    api<{ status: "pending" } | { status: "done"; connection: PublicConnectionRef }>("/connect/jellyfin/quickconnect/check", { code }),
};
export const googleLinks = {
  list: () => api<{ links: GoogleLink[] }>("/accounts/google-links"),
  set: (accountId: string, email: string) => api<{ links: GoogleLink[] }>(`/accounts/${encodeURIComponent(accountId)}/google-link`, { email }, "PUT"),
  remove: (accountId: string) => api<{ links: GoogleLink[] }>(`/accounts/${encodeURIComponent(accountId)}/google-link`, {}, "DELETE"),
};
