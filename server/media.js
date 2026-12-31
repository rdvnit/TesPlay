import http from "node:http";
import { readArtwork } from "./title-artwork.js";
import { subtitleText } from "../shared/subtitle-text.js";
import { webUrl } from "./text.js";
import { cleanCaptions } from "./youtube-captions.js";
import https from "node:https";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { randomBytes, createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { addAbortSignal, Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

class PinnedHttpAgent extends http.Agent { getName(options) { return `${super.getName(options)}:${options.validatedAddress}`; } }
class PinnedHttpsAgent extends https.Agent { getName(options) { return `${super.getName(options)}:${options.validatedAddress}`; } }
const poolOptions={keepAlive:true,maxSockets:12,maxFreeSockets:4,timeout:45000};
const httpPool=new PinnedHttpAgent(poolOptions),httpsPool=new PinnedHttpsAgent(poolOptions);

export function providerError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}
function redirectedHeaders(headers, from, to) {
  if (new URL(from).origin === new URL(to).origin) return { ...headers };
  return Object.fromEntries(Object.entries(headers || {}).filter(([key]) =>
    ["user-agent", "accept", "accept-encoding", "range"].includes(key.toLowerCase()),
  ));
}
const hostnameOf = (u) => u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
const hostPort = (u) => `${u.hostname}:${u.port || (u.protocol === "https:" ? 443 : 80)}`;

export function networkAddress(input) {
  const u = validateRemoteUrl(input);
  return { host: hostnameOf(u), exact: hostPort(u), private: addressClass(hostnameOf(u)) === "private" };
}
// An entry is a bare host (every port) or host:port with the default port filled in.
export const privateHostAllowed = (u, allowed = []) =>
  allowed.includes(hostnameOf(u)) || allowed.includes(hostPort(u));

export function addressClass(address) {
  let a = address.toLowerCase().split("%")[0];
  if (isIP(a) === 6) a = new URL(`http://[${a}]`).hostname.slice(1, -1);
  if (a.startsWith("::ffff:")) {
    const tail = a.slice(7);
    if (tail.includes(".")) a = tail;
    else {
      const parts = tail.split(":");
      if (parts.length === 2) {
        const n = parseInt(parts[0], 16) * 65536 + parseInt(parts[1], 16);
        a = [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
      }
    }
  }
  if (isIP(a) === 4) {
    if (a === "100.100.100.200" || a === "168.63.129.16") return "blocked";
    const [x, y, z] = a.split(".").map(Number);
    if (
      x === 0 ||
      x === 127 ||
      (x === 169 && y === 254) ||
      x >= 224 ||
      (x === 192 && y === 0 && (z === 0 || z === 2)) ||
      (x === 192 && y === 88 && z === 99) ||
      (x === 198 && (y === 18 || y === 19)) ||
      (x === 198 && y === 51 && z === 100) ||
      (x === 203 && y === 0 && z === 113)
    )
      return "blocked";
    if (
      x === 10 ||
      (x === 172 && y >= 16 && y <= 31) ||
      (x === 192 && y === 168) ||
      (x === 100 && y >= 64 && y <= 127)
    )
      return "private";
    return "public";
  }
  if (isIP(a) === 6) {
    const [first, second] = a.split(":").map((group) => parseInt(group || "0", 16));
    if (first >= 0xfc00 && first <= 0xfdff) return "private";
    // Only 2000::/3 is global unicast; the exclusions are special-purpose or carry an IPv4 address.
    if (
      first < 0x2000 ||
      first > 0x3fff ||
      first === 0x2002 ||
      (first === 0x2001 && (second < 0x200 || second === 0xdb8)) ||
      (first === 0x3fff && second < 0x1000)
    )
      return "blocked";
    return "public";
  }
  return "blocked";
}

export function validateRemoteUrl(input) {
  let u;
  try {
    u = webUrl(input);
  } catch {
    throw providerError("Enter a valid HTTP or HTTPS address.");
  }
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password)
    throw providerError(
      "Only HTTP(S) addresses without embedded login details are supported.",
    );
  const host = hostnameOf(u);
  if (
    !host ||
    host === "metadata.google.internal" ||
    host.endsWith(".metadata.google.internal") ||
    host === "instance-data" ||
    host.endsWith(".localhost") ||
    host === "localhost"
  )
    throw providerError("That network destination is not allowed.");
  if (isIP(host) && addressClass(host) === "blocked")
    throw providerError("That network destination is not allowed.");
  u.hash = "";
  return u;
}

export function plexOriginal(input) {
  const u = new URL(input);
  const original = u.pathname.endsWith("/photo/:/transcode") && u.searchParams.get("url");
  return original && /^\/library\//.test(original) ? new URL(original, u).toString() : null;
}

export async function requestRemote(input, options = {}, depth = 0) {
  options.signal?.throwIfAborted();
  const u = validateRemoteUrl(input);
  const host = hostnameOf(u);
  let addresses;
  try {
    addresses = isIP(host)
      ? [{ address: host, family: isIP(host) }]
      : await lookup(host, { all: true });
  } catch {
    options.signal?.throwIfAborted();
    throw providerError("The provider address could not be resolved. Check its current address with the provider.", 502);
  }
  if (!addresses.length)
    throw providerError("The provider address could not be resolved.", 502);
  const classes = addresses.map((a) => addressClass(a.address));
  if (classes.includes("blocked"))
    throw Object.assign(providerError("The provider resolves to a restricted network destination."), { restricted: true });
  if (classes.includes("private") && !privateHostAllowed(u, options.allowedPrivateHosts))
    throw Object.assign(
      providerError("The provider resolves to a restricted network destination. The server owner can allow home network addresses for an account."),
      { restricted: true },
    );
  const selected = addresses[0];
  options.signal?.throwIfAborted();
  const headers = {
    "User-Agent": "TesPlay/0.2",
    "Accept-Encoding": "identity",
    ...options.headers,
  };
  const response = await new Promise((resolve, reject) => {
    const request = (u.protocol === "https:" ? https : http).request(
      u,
      {
        method: options.method || "GET",
        headers,
        agent: u.protocol === "https:" ? httpsPool : httpPool,
        validatedAddress: selected.address,
        lookup: (_host, opts, cb) =>
          opts.all
            ? cb(null, [selected])
            : cb(null, selected.address, selected.family),
        timeout: options.timeout || 25000,
        signal: options.signal,
      },
      resolve,
    );
    request.once("error", () =>
      reject(
        providerError(
          "Cannot reach the provider. Check its address and network access.",
          502,
        ),
      ),
    );
    request.once("timeout", () => request.destroy());
    // An answer that switches protocols closes the connection without a response or an error.
    request.once("close", () => reject(providerError("The provider closed the connection.", 502)));
    if (options.onSocket) request.once("socket", options.onSocket);
    if (options.body) request.write(options.body);
    request.end();
  });
  if (
    [301, 302, 303, 307, 308].includes(response.statusCode) &&
    response.headers.location
  ) {
    response.resume();
    if (depth >= 5)
      throw providerError("The provider returned too many redirects.", 502);
    const next = validateRemoteUrl(new URL(response.headers.location, u));
    const forwardedHeaders = redirectedHeaders(headers, u, next);
    if (options.body && next.origin !== u.origin)
      throw providerError("Unexpected authentication redirect.", 502);
    return requestRemote(
      next,
      {
        ...options,
        headers: forwardedHeaders,
        ...(response.statusCode === 303
          ? { method: "GET", body: undefined }
          : {}),
      },
      depth + 1,
    );
  }
  response.finalUrl = u.toString();
  return response;
}

export async function readBytes(stream, max = 16 * 1024 * 1024) {
  const parts = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > max) {
      stream.destroy();
      throw providerError("The provider response is too large.", 502);
    }
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

export async function readBody(stream, max) {
  return (await readBytes(stream, max)).toString("utf8");
}

export async function remoteData(url, options = {}) {
  const response = await requestRemote(url, options);
  if (response.statusCode < 200 || response.statusCode >= 300) {
    let oauthCode;
    if (options.oauthToken) {
      try {
        const data = JSON.parse(await readBody(response, 16 * 1024));
        if (['invalid_grant', 'invalid_client'].includes(data.error)) oauthCode = data.error;
      } catch { response.destroy(); }
    } else response.resume();
    throw Object.assign(providerError(
      `Provider returned HTTP ${response.statusCode}. Check the connection and permissions.`,
      response.statusCode === 401 || response.statusCode === 403 ? 400 : 502,
    ), { oauthCode });
  }
  const body = await readBody(response, options.maxBytes);
  if (options.text) return body;
  try {
    return JSON.parse(body);
  } catch {
    throw providerError("The provider returned an invalid response.", 502);
  }
}

export async function containedPath(root, relative = "") {
  if (typeof root !== "string" || !path.isAbsolute(root))
    throw providerError("Set an absolute local media folder on the server.");
  if (
    typeof relative !== "string" ||
    relative.includes("\0") ||
    path.isAbsolute(relative)
  )
    throw providerError("Invalid media path.");
  const realRoot = await realpath(root).catch(() => {
    throw providerError("The media folder is not mounted or is unavailable.");
  });
  const resolved = await realpath(path.resolve(realRoot, relative)).catch(
    () => {
      throw providerError("Media was not found.", 404);
    },
  );
  if (resolved !== realRoot && !resolved.startsWith(realRoot + path.sep))
    throw providerError("Media path is outside the configured folder.", 403);
  return resolved;
}

export function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!m || (!m[1] && !m[2]) || size < 1) return false;
  let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  let end = m[1]
    ? m[2]
      ? Math.min(Number(m[2]), size - 1)
      : size - 1
    : size - 1;
  if (
    ![start, end].every(Number.isSafeInteger) ||
    start < 0 ||
    start >= size ||
    end < start
  )
    return false;
  return { start, end };
}

export function rewriteHls(text, base, register) {
  let sequence = Number(text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)?.[1] || 0);
  let segment = false;
  const resolve = (uri, metadata) => register(webUrl(uri, base).toString(), metadata);
  return text
    .split(/\r?\n/)
    .map((line) => {
      if (!line.trim()) return line;
      if (!line.startsWith("#")) {
        const metadata = segment && Number.isSafeInteger(sequence) ? { sequence: sequence++ } : undefined;
        segment = false;
        return resolve(line.trim(), metadata);
      }
      if (line.startsWith('#EXTINF:')) segment = true;
      return line.replace(
        /URI="([^"]+)"/g,
        (_, uri) => `URI="${resolve(uri)}"`,
      );
    })
    .join("\n");
}

const PLAYLIST_ENTRIES = 15000;
export function rewriteLimitedHls(text, base, register, limit = PLAYLIST_ENTRIES) {
  const urls = new Set();
  rewriteHls(text, base, (url) => { urls.add(url); return url; });
  if (urls.size > limit) throw providerError("This playlist has too many parts to play.", 502);
  return rewriteHls(text, base, register);
}

function capChannelsMaster(text, {cap, width, height}) {
  const lines = text.split(/\r?\n/), output = [];
  let selected = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('#EXT-X-I-FRAME-STREAM-INF:')) continue;
    if (!line.startsWith('#EXT-X-STREAM-INF:')) { output.push(line); continue; }
    const uri = lines[++i]?.trim();
    if (!uri || uri.startsWith('#')) throw providerError('Channels DVR returned an invalid variant.', 502);
    if (selected) continue;
    selected = true;
    const variant = new URL(uri, 'https://playlist.invalid/');
    const controlled = new Set(['resolution', 'bitrate', 'abitrate', 'achannels']);
    const query = variant.search.slice(1).split('&').filter(part =>
      !controlled.has(new URLSearchParams(part).keys().next().value));
    query.push(`resolution=${height}`, `bitrate=${Math.max(300, Math.floor(cap * 0.85) - 2 * 128)}`, 'abitrate=128');
    const rewrittenUri = uri.split(/[?#]/)[0] + '?' + query.filter(Boolean).join('&');
    let info = line.replace(/([:,])BANDWIDTH=[^,]*/, `$1BANDWIDTH=${cap * 1000}`)
      .replace(/([:,])RESOLUTION=[^,]*/, `$1RESOLUTION=${width}x${height}`)
      .replace(/,AVERAGE-BANDWIDTH=[^,]*/g, '');
    if (!/[:,]BANDWIDTH=/.test(info)) info += `,BANDWIDTH=${cap * 1000}`;
    if (!/[:,]RESOLUTION=/.test(info)) info += `,RESOLUTION=${width}x${height}`;
    output.push(info, rewrittenUri);
  }
  if (!selected) throw providerError('Channels DVR did not return a quality variant.', 502);
  return output.join('\n');
}

export function subtitleToVtt(text) {
  if (text.trimStart().startsWith("WEBVTT")) return text;
  return (
    "WEBVTT\n\n" +
    text.replace(/^\uFEFF/, "").replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2")
  );
}

const shorten = (id) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) ? `~${Buffer.from(id.replaceAll("-", ""), "hex").toString("base64url")}`
  : /^[0-9a-f]{64}$/.test(id) ? `=${Buffer.from(id, "hex").toString("base64url")}` : id;
const lengthen = (id) => {
  if (!/^[~=]/.test(id)) return id;
  const hex = Buffer.from(id.slice(1), "base64url").toString("hex");
  return id[0] === "=" ? hex : hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
};
const packedFields = new Set(["kind", "expires", "userId", "profileId", "connectionId", "identity", "access", "url", "headers", "allowedPrivateHosts"]);
function packArtwork(record) {
  if (Object.keys(record).some((name) => record[name] !== undefined && !packedFields.has(name))) return { ...record, expires: null };
  const { userId, profileId, connectionId, identity, access, url, headers, allowedPrivateHosts } = record;
  return [url, shorten(userId), shorten(profileId), connectionId ? shorten(connectionId) : 0, identity ? shorten(identity) : 0,
    access || 0, allowedPrivateHosts?.length ? allowedPrivateHosts : 0, headers === "plex" || Object.keys(headers || {}).length ? headers : 0];
}
function unpackArtwork(value) {
  if (!Array.isArray(value)) return value;
  const [url, userId, profileId, connectionId, identity, access, allowedPrivateHosts, headers] = value;
  return { kind: "artwork", url, userId: lengthen(userId), profileId: lengthen(profileId), connectionId: connectionId ? lengthen(connectionId) : undefined,
    identity: identity ? lengthen(identity) : null, access: access || undefined, allowedPrivateHosts: allowedPrivateHosts || [], headers: headers || {} };
}

export const mediaTypes = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".vtt": "text/vtt",
  ".srt": "application/x-subrip",
};

export function createArtworkCache({ maxBytes = 32 * 1024 * 1024, maxItem = 1024 * 1024, lifetime = 6 * 3600000, now = Date.now } = {}) {
  const pictures = new Map();
  let size = 0;
  const forget = (key) => {
    size -= pictures.get(key)?.body.length || 0;
    pictures.delete(key);
  };
  return {
    key: ({ url, headers, allowedPrivateHosts }) => createHash("sha256").update(JSON.stringify([url, headers, allowedPrivateHosts])).digest("base64url"),
    open(key) {
      const picture = pictures.get(key);
      if (!picture) return;
      if (picture.expires <= now()) return forget(key);
      pictures.delete(key);
      pictures.set(key, picture);
      return Object.assign(Readable.from([picture.body]), { statusCode: 200, headers: picture.headers, finalUrl: picture.finalUrl });
    },
    keep(key, response) {
      const { headers, finalUrl } = response;
      if (!(Number(headers["content-length"]) <= maxItem)) return;
      const parts = [];
      response.on("data", (part) => parts.push(part));
      response.once("end", () => {
        const body = Buffer.concat(parts);
        if (!body.length || body.length !== Number(headers["content-length"])) return;
        forget(key);
        pictures.set(key, { body, finalUrl, expires: now() + lifetime,
          headers: Object.fromEntries(["content-type", "content-length", "accept-ranges", "etag", "last-modified"].filter((name) => headers[name]).map((name) => [name, headers[name]])) });
        size += body.length;
        while (size > maxBytes) forget(pictures.keys().next().value);
      });
    },
  };
}

export function createMediaService(ctx, { requestRemote: requestInjected = requestRemote } = {}) {
  const artworkCache = createArtworkCache();
  const accounts = new Map();
  let nextSweep = 0;
  function resourceMap(token) {
    for (const resources of accounts.values()) if (resources.has(token)) return resources;
  }
  const findResource = (token) => resourceMap(token)?.get(token);
  // Every use moves a link and its parents to the end, so the front of each account's map is unused longest and expires first.
  function touch(token) {
    const resources = resourceMap(token);
    for (let item; (item = resources?.get(token)); token = item.parentToken || item.transcodeToken) {
      resources.delete(token);
      item.expires = Date.now() + 12 * 3600000;
      resources.set(token, item);
    }
  }
  function makeRoom(userId, now) {
    if (now >= nextSweep) {
      nextSweep = now + 60000;
      for (const [id, resources] of accounts) {
        for (const [token, item] of resources) if (item.expires < now) resources.delete(token); else break;
        if (!resources.size) accounts.delete(id);
      }
    }
    if (!accounts.has(userId)) accounts.set(userId, new Map());
    const resources = accounts.get(userId);
    if (resources.size >= 20000)
      for (const token of resources.keys()) if (resources.size >= 18000) resources.delete(token); else break;
    return resources;
  }
  const artworkLinks = new Map();
  const channelsSession = item => item.kind === 'hls' &&
    /^\/(devices\/ANY\/channels\/\d{1,5}(\.\d{1,3})?|dvr\/files\/\d{1,10})\/hls$/.test(item.channelsSessionPath || '');
  const socketOwners = new WeakMap();
  const watchedSockets = new WeakSet();
  const unavailableArtwork = (res) => res.status(200)
    .set("Cache-Control", "private, max-age=300")
    .set("X-TesPlay-Artwork", "unavailable")
    .type("image/svg+xml")
    .send('<svg xmlns="http://www.w3.org/2000/svg" width="480" height="720" viewBox="0 0 480 720"><rect width="480" height="720" fill="#17202b"/><g transform="translate(192 312)" fill="none" stroke="#64758a" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="12" width="88" height="72" rx="10"/><path d="M36 12v72m24-72v72M4 36h32m24 0h32M4 60h32m24 0h32"/></g></svg>');
  function identity(connection, profileId) {
    if (connection?.type === 'channels') return createHash('sha256').update(connection.config.url || '').digest('hex');
    if (connection?.type === 'stremio') return createHash('sha256').update(JSON.stringify([connection.config.authKey || '', (connection.config.addons || []).map(a => [a.key, a.url, a.enabled])])).digest('hex');
    if (connection?.type !== "plex") return null;
    return createHash("sha256")
      .update(
        JSON.stringify([
          connection.config.url,
          connection.config.profileTokens?.[profileId]?.token ||
            connection.config.token ||
            "",
          connection.config.ownerProfileId || "",
        ]),
      )
      .digest("hex");
  }
  function register(req, connection, resource) {
    const now = Date.now();
    const profileId = ctx.getProfileId(req);
    const record = {
      ...resource,
      access: resource.access || req.mediaAccess,
      userId: req.user.id,
      profileId,
      connectionId: connection?.id,
      identity: identity(connection, profileId),
      expires: now + 12 * 3600000,
    };
    if (resource.kind === "artwork" && ctx.sealMedia) {
      const plexSignIn = connection?.type === "plex" && ctx.plexArtworkHeaders && record.headers?.["X-Plex-Token"];
      const artwork = packArtwork(plexSignIn ? { ...record, headers: "plex" } : record), key = JSON.stringify(artwork);
      let link = artworkLinks.get(key);
      if (!link) {
        link = `/api/media/a_${ctx.sealMedia(artwork)}`;
        if (artworkLinks.size >= 5000) artworkLinks.delete(artworkLinks.keys().next().value);
        artworkLinks.set(key, link);
      }
      return link;
    }
    const id = `m_${randomBytes(24).toString("base64url")}`;
    makeRoom(req.user.id, now).set(id, record);
    return `/api/media/${id}`;
  }
  function authorizedResource(req) {
    let item;
    try {
      item =
        req.params.token.startsWith("a_") &&
        ctx.openMedia &&
        req.params.token.length < 12000
          ? unpackArtwork(ctx.openMedia(req.params.token.slice(2)))
          : findResource(req.params.token);
    } catch {
    }
    if (
      !item ||
      (item.expires && item.expires < Date.now()) ||
      item.userId !== req.user.id ||
      item.profileId !== ctx.getProfileId(req)
    )
      throw providerError(
        "This media link expired. Open the title again.",
        404,
      );
    if(req.session?.scope === 'remote' && item.kind !== 'artwork')
      throw providerError('This browser is authorized as a remote only.',403);
    if (item.remoteRoomId) ctx.authorizeRemoteMedia(req, item);
    const connection = item.connectionId
      ? ctx.getConnection(req, item.connectionId)
      : null;
    if(connection && item.access && ctx.assertAccess) ctx.assertAccess(req,connection,item.access);
    if (item.identity !== identity(connection, ctx.getProfileId(req)))
      throw providerError(
        connection?.type === 'channels' ? 'Your Channels DVR connection changed. Open the title again.' : connection?.type === 'stremio' ? 'Your Stremio connection changed. Open the title again.' : "The selected Plex profile changed. Open the title again.",
        404,
      );
    if (connection?.privateHosts) item.allowedPrivateHosts = connection.privateHosts;
    if (item.headers === "plex") item.headers = ctx.plexArtworkHeaders(req, connection);
    touch(req.params.token);
    return {item, connection};
  }
  async function youtubeCaptions(item, signal, onSocket) {
    if (item.captionText || item.captionRetry > Date.now()) return item.captionText;
    const limit = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
    try {
      const upstream = await requestInjected(item.url, { headers: item.headers, allowedPrivateHosts: [], timeout: 8000, signal: limit, onSocket });
      if (upstream.statusCode !== 200) {
        upstream.resume();
        throw providerError("YouTube did not send these subtitles.", 502);
      }
      const text = await readBody(addAbortSignal(limit, upstream), 10 * 1024 * 1024);
      return item.captionText = cleanCaptions(text, { automatic: item.captions === "automatic" });
    } catch (error) {
      if (signal.aborted) throw error;
      item.captionRetry = Date.now() + 15000;
    }
  }
  async function heartbeatHandler(req, res, next) {
    const controller = new AbortController();
    res.once('close', () => {if (!res.writableFinished) controller.abort();});
    try {
      const {item, connection} = authorizedResource(req);
      if (item.transcode && ctx.transcoder?.touch(req.params.token)) {
        item.expires = Date.now() + 12 * 3600000;
        return res.set('Cache-Control', 'private, no-store').json({ok: true});
      }
      const channels = connection?.type === 'channels' && channelsSession(item);
      if (!channels && (connection?.type !== 'plex' || item.kind !== 'hls' || !/^[a-f0-9]{24}$/.test(item.plexSessionId || '')))
        throw providerError('This media does not have a Plex transcode session.', 400);
      const url = new URL(channels ? item.channelsSessionPath : '/video/:/transcode/universal/ping', validateRemoteUrl(connection.config.url));
      if (!channels) url.searchParams.set('session', item.plexSessionId);
      item.controllers ??= new Set();
      item.controllers.add(controller);
      res.once('close', () => item.controllers.delete(controller));
      try {
        const response = await requestRemote(url.toString(), {
          headers: item.headers,
          allowedPrivateHosts: connection.privateHosts,
          method: channels ? 'PUT' : 'GET', timeout: 10000, signal: controller.signal,
        });
        response.resume();
        if (response.statusCode < 200 || response.statusCode >= 300) throw new Error();
      } catch {
        throw providerError(`${channels ? 'Channels DVR' : 'Plex'} could not keep this stream active.`, 502);
      }
      item.expires = Date.now() + 12 * 3600000;
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({ok: true});
    } catch (error) {next(error);}
  }
  async function handler(req, res, next) {
    const controller = new AbortController();
    let item;
    res.once("close", () => {
      if (!res.writableFinished) controller.abort();
    });
    try {
      const wanted = readArtwork(req.query);
      const authorized = wanted && req.params.token === "none" ? { item: { kind: "artwork" }, connection: null } : authorizedResource(req);
      item = authorized.item;
      const connection = authorized.connection;
      res.locals.provider = connection?.type;
      item.controllers ??= new Set();
      item.controllers.add(controller);
      res.once("close", () => item.controllers.delete(controller));
      item.expires = Date.now() + 12 * 3600000;
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      if ((item.transcode || item.transcodeFile) && ctx.transcoder)
        return await ctx.transcoder.handle(req, res, item, req.params.token, controller.signal, (name) => register(req, connection, {
          transcodeFile: name, transcodeToken: req.params.token, access: item.access,
          remoteRoomId: item.remoteRoomId, remoteHostSessionId: item.remoteHostSessionId, remoteMediaId: item.remoteMediaId,
        }));
      if (item.manifest && item.manifest.expires > Date.now())
        return res.type("application/vnd.apple.mpegurl").send(item.manifest.text);
      if (item.hlsText) {
        item.children ??= new Map();
        const rewritten = rewriteLimitedHls(item.hlsText, "https://playlist.invalid/", (url) => {
          const previous = item.children.get(url);
          if (previous && findResource(previous.slice('/api/media/'.length))) return previous;
          const child = register(req, connection, {
            url,
            parentToken: req.params.token,
            remoteRoomId: item.remoteRoomId,
            remoteHostSessionId: item.remoteHostSessionId,
            remoteMediaId: item.remoteMediaId,
          });
          item.children.set(url, child);
          return child;
        });
        return res.type("application/vnd.apple.mpegurl").send(rewritten);
      }
      if (item.root) {
        const filename = await containedPath(item.root, item.relative);
        const info = await stat(filename);
        if (!info.isFile()) throw providerError("Media file not found.", 404);
        const range = parseRange(req.headers.range, info.size);
        res.setHeader('X-TesPlay-Representation-Id', 'mr1_' + createHash('sha256').update(`tesplay-file-v1\0${req.params.token}\0${info.size}\0${info.mtimeMs}\0${info.ino}`).digest('base64url'));
        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader(
          "Content-Type",
          mediaTypes[path.extname(filename).toLowerCase()] ||
            "application/octet-stream",
        );
        if (range === false)
          return res
            .status(416)
            .set("Content-Range", `bytes */${info.size}`)
            .end();
        if (range)
          res
            .status(206)
            .set(
              "Content-Range",
              `bytes ${range.start}-${range.end}/${info.size}`,
            );
        res.setHeader(
          "Content-Length",
          range ? range.end - range.start + 1 : info.size,
        );
        if (req.method === "HEAD") return res.end();
        const stream = createReadStream(filename, range || {});
        res.once("close", () => stream.destroy());
        stream.once("error", () => res.destroy());
        stream.pipe(res);
        return;
      }
      const currentHeaders = item.getHeaders
        ? await item.getHeaders(req, connection)
        : item.headers;
      const headers = {
        ...currentHeaders,
        ...(req.headers.range && item.kind !== "hls" ? { Range: req.headers.range } : {}),
      };
      const retainSocket = (socket) => {
        const previous = socketOwners.get(socket);
        if (previous !== item) previous?.sockets?.delete(socket);
        item.sockets ??= new Set();
        item.sockets.add(socket);
        socketOwners.set(socket, item);
        if (!watchedSockets.has(socket)) {
          watchedSockets.add(socket);
          socket.once("close", () => socketOwners.get(socket)?.sockets?.delete(socket));
        }
      };
      if (item.captions) {
        const captions = await youtubeCaptions(item, controller.signal, retainSocket);
        if (!captions) res.set("X-TesPlay-Captions", "unavailable");
        return res.type("text/vtt").send(captions || "WEBVTT\n");
      }
      let artworkKey, picture, upstream, brief = false;
      const open = async (source, timeout) => {
        artworkKey = item.kind === "artwork" && req.method === "GET" && !req.headers.range ? artworkCache.key(source) : undefined;
        picture = artworkKey && artworkCache.open(artworkKey);
        return picture || await (item.kind === "artwork" ? requestInjected : requestRemote)(source.url, {
          headers: source.headers,
          allowedPrivateHosts: source.allowedPrivateHosts,
          timeout,
          signal: controller.signal,
          onSocket: retainSocket,
        });
      };
      if (wanted?.logo && item.kind === "artwork") {
        const logo = await ctx.channelLogos?.open(...wanted.logo);
        if (logo) { upstream = logo; item = { ...item, url: logo.finalUrl }; }
        else brief = true;
      } else if (wanted && item.kind === "artwork" && ctx.titleArtwork?.configured()) try {
        const url = await ctx.titleArtwork.artwork(wanted);
        if (url) {
          const response = await open({ url, headers: {}, allowedPrivateHosts: [] }, 8000);
          if (response.statusCode === 200) { upstream = response; item = { ...item, url }; }
          else { response.resume(); brief = true; }
        }
      } catch (error) {
        if (controller.signal.aborted) throw error;
        brief = true;
      }
      if (!upstream && !item.url) return res.status(404).set("Cache-Control", "private, max-age=300").end();
      upstream ||= await open({ ...item, headers }, 45000);
      for (let attempt = 0; item.hlsChild && connection?.type === 'xtream' &&
           [403, 408, 429, 502, 503, 504].includes(upstream.statusCode) && attempt < 2; attempt++) {
        upstream.resume();
        const parent = findResource(item.parentToken);
        if (attempt === 0 && upstream.statusCode === 403 && parent?.entryUrl) {
          const renewed = await requestRemote(parent.entryUrl, {
            headers: parent.entryHeaders, allowedPrivateHosts: parent.allowedPrivateHosts,
            timeout: 45000, signal: controller.signal, onSocket: retainSocket,
          });
          if (renewed.statusCode >= 200 && renewed.statusCode < 300) {
            const text = await readBody(renewed, 2 * 1024 * 1024);
            if (text.trimStart().startsWith('#EXTM3U')) {
              let replacement;
              rewriteHls(text, renewed.finalUrl, (url, metadata) => {
                if (metadata && metadata.sequence === item.hlsSequence)
                  replacement = validateRemoteUrl(url);
                return url;
              });
              if (replacement) {
                const refreshedHeaders = redirectedHeaders(parent.entryHeaders, parent.entryUrl, renewed.finalUrl);
                item.url = replacement.toString();
                item.headers = replacement.origin === new URL(renewed.finalUrl).origin ? refreshedHeaders : {};
                parent.url = renewed.finalUrl;
                parent.headers = refreshedHeaders;
                parent.manifest = undefined;
              }
            }
          } else renewed.resume();
        }
        await delay(250 * 2 ** attempt, undefined, { signal: controller.signal });
        upstream = await requestRemote(item.url, {
          headers: { ...item.headers, ...(req.headers.range ? { Range: req.headers.range } : {}) }, allowedPrivateHosts: item.allowedPrivateHosts,
          timeout: 45000, signal: controller.signal, onSocket: retainSocket,
        });
      }
      // A Plex server whose photo resizer fails can still send the original.
      const original = item.kind === "artwork" && upstream.statusCode >= 400 && plexOriginal(item.url);
      if (original) {
        upstream.resume();
        upstream = await open({ ...item, headers, url: original }, 45000);
      }
      const contentType = String(
        upstream.headers["content-type"] || "application/octet-stream",
      );
      if (upstream.statusCode >= 400) {
        upstream.resume();
        if (item.kind === "artwork") return unavailableArtwork(res);
        return res.status(upstream.statusCode === 416 ? 416 : 502).json({
          error: `Media provider returned HTTP ${upstream.statusCode}.`,
        });
      }
      const hls =
        /mpegurl/i.test(contentType) ||
        /\.m3u8(?:\?|$)/i.test(upstream.finalUrl) ||
        item.kind === "hls";
      if (hls) {
        let manifest = await readBody(upstream, 2 * 1024 * 1024);
        let manifestOrigin = item.url, sourceHeaders = currentHeaders;
        if (!manifest.trimStart().startsWith("#EXTM3U") && item.entryUrl) {
          manifestOrigin = item.entryUrl;
          sourceHeaders = item.entryHeaders;
          upstream = await requestRemote(manifestOrigin, {
            headers: sourceHeaders, allowedPrivateHosts: item.allowedPrivateHosts,
            timeout: 45000, signal: controller.signal,
            onSocket: retainSocket,
          });
          if (upstream.statusCode < 200 || upstream.statusCode >= 300) {
            upstream.resume();
            throw providerError("The live playlist could not be renewed.", 502);
          }
          manifest = await readBody(upstream, 2 * 1024 * 1024);
        }
        if (!manifest.trimStart().startsWith("#EXTM3U"))
          throw providerError(
            "The provider did not return an HLS playlist.",
            502,
          );
        const manifestHeaders = redirectedHeaders(sourceHeaders, manifestOrigin, upstream.finalUrl);
        if (connection?.type === 'xtream' && upstream.finalUrl !== item.url &&
            (!item.getHeaders || new URL(upstream.finalUrl).origin === new URL(item.url).origin)) {
          item.entryUrl ??= item.url;
          item.entryHeaders ??= currentHeaders;
          item.headers = manifestHeaders;
          item.url = upstream.finalUrl;
        }
        if (item.channelsQuality && connection?.type === 'channels' && channelsSession(item))
          manifest = capChannelsMaster(manifest, item.channelsQuality);
        item.children ??= new Map();
        const rewritten = rewriteLimitedHls(manifest, upstream.finalUrl, (url, metadata) => {
          if (item.channelsBoundary && connection?.type === 'channels') {
            const childUrl = validateRemoteUrl(url);
            if (childUrl.origin !== validateRemoteUrl(connection.config.url).origin ||
                !childUrl.pathname.startsWith(item.channelsBoundary + '/'))
              throw providerError('Channels DVR returned a media URL outside this session.', 502);
          }
          const previous = item.children.get(url);
          if (previous && findResource(previous.slice('/api/media/'.length))) return previous;
          const child = register(req, connection, {
            url,
            remoteRoomId: item.remoteRoomId,
            remoteHostSessionId: item.remoteHostSessionId,
            remoteMediaId: item.remoteMediaId,
            hlsChild: true,
            ...(item.channelsBoundary ? {channelsBoundary:item.channelsBoundary} : {}),
            parentToken: req.params.token,
            hlsSequence: manifest.includes('#EXT-X-BYTERANGE:') ? undefined : metadata?.sequence,
            allowedPrivateHosts: item.allowedPrivateHosts,
            headers: new URL(url).origin === new URL(upstream.finalUrl).origin ? manifestHeaders : {},
          });
          item.children.set(url, child);
          if (item.children.size > 20000) item.children.delete(item.children.keys().next().value);
          return child;
        });
        item.manifest = { text: rewritten, expires: Date.now() + 1000 };
        return res.type("application/vnd.apple.mpegurl").send(rewritten);
      }
      if (item.kind === "subtitle")
        return res
          .type("text/vtt")
          .send(subtitleToVtt(subtitleText(await readBytes(upstream, 2 * 1024 * 1024), item.language)));
      if (
        !/^(?:video\/|audio\/|image\/(?:png|jpeg|jpg|webp|gif|avif)(?:;|$)|(?:application|binary)\/octet-stream(?:;|$)|application\/(?:x-subrip|mp4)(?:;|$)|text\/(?:vtt|plain)(?:;|$))/i.test(
          contentType,
        )
      ) {
        upstream.destroy();
        throw providerError(
          "The provider returned an unsupported media response.",
          502,
        );
      }
      const totalMatch = /^bytes \d+-\d+\/(\d+)$/.exec(String(upstream.headers['content-range'] || ''));
      const total = totalMatch?.[1] || (upstream.statusCode === 200 ? upstream.headers['content-length'] : undefined);
      if (total && /^\d+$/.test(String(total))) res.setHeader('X-TesPlay-Representation-Id', 'mr1_' + createHash('sha256').update(`tesplay-proxy-v1\0${req.params.token}\0${item.url}\0${total}\0${upstream.headers.etag || ''}\0${upstream.headers['last-modified'] || ''}`).digest('base64url'));
      res.status(upstream.statusCode).setHeader("Content-Type", contentType);
      if (item.kind === "artwork" && upstream.statusCode === 200) res.setHeader("Cache-Control", `private, max-age=${brief ? 300 : 86400}`);
      for (const name of ["content-length", "content-range", "accept-ranges"])
        if (upstream.headers[name]) res.setHeader(name, upstream.headers[name]);
      if (req.method === "HEAD") {
        upstream.destroy();
        return res.end();
      }
      res.once("close", () => upstream.destroy());
      upstream.once("error", () => res.destroy());
      if (artworkKey && !picture && upstream.statusCode === 200) artworkCache.keep(artworkKey, upstream);
      upstream.pipe(res);
    } catch (error) {
      if (item?.kind === "artwork" && (error.status === 502 || error.restricted) && !controller.signal.aborted && !res.headersSent)
        return unavailableArtwork(res);
      next(error);
    }
  }
  function releaseHandler(req, res, next) {
    try {
      const item = findResource(req.params.token);
      if (!item) return res.json({ released: true });
      if (item.userId !== req.user.id || item.profileId !== ctx.getProfileId(req))
        throw providerError("This stream belongs to another viewer.", 403);
      const idle = new Set([httpPool, httpsPool].flatMap(pool => Object.values(pool.freeSockets).flat()));
      const pending = [req.params.token], visited = new Set();
      while (pending.length) {
        const id = pending.pop();
        if (visited.has(id)) continue;
        visited.add(id);
        const resource = findResource(id);
        if (!resource || resource.userId !== req.user.id || resource.profileId !== item.profileId) continue;
        for (const child of resource.children?.values() || []) pending.push(child.slice('/api/media/'.length));
        for (const active of resource.controllers || []) active.abort();
        ctx.transcoder?.release(id);
        for (const socket of resource.sockets || [])
          if (idle.has(socket) && socketOwners.get(socket) === resource) socket.destroy();
        if (channelsSession(resource)) {
          void (async () => {
            try {
              const connection = ctx.getConnection(req, resource.connectionId);
              if (connection.type !== 'channels' || resource.identity !== identity(connection, resource.profileId)) return;
              const base = validateRemoteUrl(connection.config.url);
              const response = await requestRemote(new URL(resource.channelsSessionPath, base), {
                method:'DELETE', timeout:3000, allowedPrivateHosts:connection.privateHosts,
                signal:AbortSignal.timeout(3000),
              });
              response.resume();
            } catch {}
          })();
        }
        resourceMap(id)?.delete(id);
      }
      res.json({ released: true });
    } catch (error) { next(error); }
  }
  const playback = (req, connection, { resource, type, streamKind }) =>
    ({ url: register(req, connection, resource), type, ...(streamKind ? { streamKind } : {}) });
  return { register, handler, heartbeatHandler, releaseHandler, playback };
}
