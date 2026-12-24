import { assertAllowed } from "./access.js";
import { categoryLoaded } from './iptv-selection.js';
import { cleanText, httpError, validateMediaItem } from "./security.js";
import { emptyLiveLayout, validateLiveLayout } from "./live-layout.js";
import { cleanName } from "./iptv-names.js";
import { allowed, restricts } from "./parental.js";
const IPTV = new Set(["xtream", "m3u"]);
export function cleanStoredNames(item) {
  if (!IPTV.has(item.providerType)) return item;
  const kind = item.type === "live" ? "live" : item.type;
  return {
    ...item,
    title: cleanName(item.title, kind).title,
    ...(item.subtitle && item.type === "episode" ? { subtitle: cleanName(item.subtitle, "series").title } : {}),
  };
}
export function createLibraryContext(store, { getProfileId, getConnection, validateTransientItem }) {
  const stars = (req, read = store.connectionReader(req.user.id)) =>
    store.stars(getProfileId(req)).filter((s) => {
      try {
        const c = read(s.connectionId);
        if (
          s.kind === "section" &&
          c.access?.sections &&
          !c.access.sections.includes(s.id)
        )
          return false;
        if (
          s.kind === "category" &&
          c.access?.categories &&
          !c.access.categories.includes(s.id)
        )
          return false;
        if (
          s.kind === "category" &&
          c.type === "xtream" &&
          c.access &&
          !c.access.kinds.includes(s.id.split(":")[0])
        )
          return false;
        return true;
      } catch {
        return false;
      }
    });
  function visibleLibrary(req) {
    const state = store.libraryState(getProfileId(req)), read = store.connectionReader(req.user.id);
    const rules = store.parentalOf(getProfileId(req));
    // Saved titles carry no rating, so an unknown one stays listed. Playback still checks it.
    const visible = (i) => store.visibleItem(req.user.id, i, read) && (!restricts(rules) || allowed(i, { ...rules, kids: false }));
    const normalize = (i) => {
      const c = i.connectionId
        ? read(i.connectionId)
        : null;
      return cleanStoredNames({
        ...i,
        ...(c
          ? {
              providerType: c.type,
              source: c.type === "youtube" ? "YouTube" : i.source,
            }
          : {}),
      });
    };
    return {
      ...state,
      favorites: state.favorites
        .filter(visible)
        .map(normalize),
      progress: state.progress
        .filter((p) => visible(p.item))
        .map((p) => ({ ...p, item: normalize(p.item) })),
      stars: stars(req, read),
      liveLayout: store.profileSetting(getProfileId(req), "liveLayout") || emptyLiveLayout(),
      queue: store
        .queue(getProfileId(req))
        .filter(visible)
        .map(normalize),
    };
  }
  function ownedItem(req) {
    const item = validateMediaItem(req.body?.item);
    if (item.providerType === "remote-media") return validateTransientItem(req, item);
    if (item.connectionId) {
      const c = getConnection(req, item.connectionId);
      if (!categoryLoaded(c, item)) throw httpError(403, 'This category is not loaded. Enable it in IPTV settings.');
      assertAllowed(c.access, item);
    } else if (req.user.role !== "owner")
      throw httpError(403, "Choose a title from a shared connection.");
    return item;
  }
  return { stars, visibleLibrary, ownedItem };
}

export function registerLibraryRoutes(
  app,
  { store, ctx, getProfileId, visibleLibrary, ownedItem, viewableItem = ownedItem },
) {
  app.get("/api/library/state", (req, res) => res.json(visibleLibrary(req)));
  const RESTART_MS = 2 * 60_000, ABANDONED_MS = 30 * 60_000, REPORT_MS = 10_000, REPORT_GAP_MS = 30_000;
  const lastReports = new Map();
  function countChannelUse(req, item, state) {
    if (item.type !== "live") return {};
    const now = Date.now(), profileId = getProfileId(req);
    const key = `${req.session.id}:${profileId}:${item.connectionId ?? ""}:${item.id}`, last = lastReports.get(key);
    lastReports.delete(key);
    lastReports.set(key, { at: now, state });
    if (lastReports.size > 2000) lastReports.delete(lastReports.keys().next().value);
    const gap = last ? now - last.at : Infinity;
    const started = state === "playing" && (gap > ABANDONED_MS || (last.state === "stopped" && gap > RESTART_MS));
    const watched = last?.state === "playing" ? gap > REPORT_GAP_MS ? REPORT_MS : gap : 0;
    return started || watched ? { channelUse: store.recordChannelUse(profileId, item, { plays: started ? 1 : 0, seconds: watched / 1000 }, now) } : {};
  }
  function verifyProfile(req) {
    if (
      req.body?.profileId !== undefined &&
      req.body.profileId !== getProfileId(req)
    )
      throw httpError(
        409,
        "The active profile changed. Try again in this profile.",
      );
  }
  app.post("/api/library/favorites", async (req, res) => {
    verifyProfile(req);
    const item = ownedItem(req);
    if (item.providerType === "remote-media") throw httpError(400, "Temporary videos stay in your phone remote until it disconnects.");
    const saved = store.libraryState(getProfileId(req)).favorites.some((f) => f.connectionId === item.connectionId && f.type === item.type && f.id === item.id);
    const favorites = store.toggleFavorite(getProfileId(req), saved ? item : await viewableItem(req));
    const c = item.connectionId && ctx.syncProviderFavorite ? ctx.getConnection(req, item.connectionId) : null;
    const server = { jellyfin: "Jellyfin", emby: "Emby", silo: "Silo" }[c?.type];
    if (server) {
      const on = favorites.some((f) => f.connectionId === item.connectionId && f.type === item.type && f.id === item.id);
      try { await ctx.syncProviderFavorite(req, c, item, on); }
      catch { return res.json({ favorites, jellyfinSyncError: `Saved in TesPlay, but ${server} could not update its favorites.` }); }
    }
    res.json({ favorites });
  });
  app.post("/api/library/progress", async (req, res) => {
    if (
      req.body?.profileId !== undefined &&
      req.body.profileId !== getProfileId(req)
    )
      throw httpError(
        409,
        "The active profile changed. Reopen the title to continue.",
      );
    const item = await viewableItem(req);
    const { seconds, duration } = req.body;
    if (
      !Number.isFinite(seconds) ||
      !Number.isFinite(duration) ||
      seconds < 0 ||
      duration < 0 ||
      seconds > 604800 ||
      duration > 604800 ||
      (duration > 0 && seconds > duration + 5)
    )
      throw httpError(
        400,
        "Playback progress must be a valid position and duration in seconds.",
      );
    if (item.providerType === "remote-media") return res.json({ ok: true });
    store.saveProgress(getProfileId(req), item, req.body.state === 'reset' ? 0 : seconds, duration);
    const used = countChannelUse(req, item, req.body.state);
    let c;
    if (item.connectionId) {
      try {
        c = ctx.getConnection(req, item.connectionId);
      } catch {
        return res.json({
          ok: true, ...used,
          connectionSyncError: 'Saved in TesPlay, but the source connection is unavailable. Check your connection in Settings and reopen the title.',
        });
      }
    }
    if (c && c.type !== 'plex') {
      try {
        await ctx.syncProviderProgress?.(req, c, item, seconds, duration, req.body.state);
      } catch {
        const name = { channels: 'Channels DVR', jellyfin: 'Jellyfin', emby: 'Emby', silo: 'Silo' }[c.type] || c.name;
        return res.json({ ok: true, ...used, [`${c.type}SyncError`]: `Saved in TesPlay, but ${name} could not update. Check your ${name} connection.` });
      }
      return res.json({ ok: true, ...used });
    }
    let plexSyncError;
    try {
      if (c) await ctx.syncPlexProgress?.(
        req,
        item,
        seconds,
        duration,
        req.body.state,
      );
    } catch {
      plexSyncError =
        "Saved in TesPlay, but Plex could not update. Check your Plex connection.";
    }
    res.json({ ok: true, ...used, ...(plexSyncError ? { plexSyncError } : {}) });
  });
  app.post("/api/library/stars", (req, res) => {
    verifyProfile(req);
    const value = req.body;
    if (!["category", "channel", "section"].includes(value?.kind))
      throw httpError(400, "Choose a channel, library or category to star.");
    const c = ctx.getConnection(req, value.connectionId);
    const id = cleanText(value.id, "Star ID", 200),
      title = cleanText(value.title, "Star name", 200);
    if (
      value.kind === "channel" &&
      (c.type !== "youtube" || !/^UC[A-Za-z0-9_-]{22}$/.test(id))
    )
      throw httpError(400, "Choose a YouTube channel.");
    if (value.kind === "section" && c.type !== "plex")
      throw httpError(400, "Choose a Plex library.");
    if (value.kind === "category" && !["xtream", "m3u", "stremio"].includes(c.type))
      throw httpError(400, "Choose an IPTV category.");
    res.json({
      stars: store.toggleStar(getProfileId(req), {
        connectionId: c.id,
        kind: value.kind,
        id,
        title,
      }),
    });
  });
  app.put("/api/library/live-layout", (req, res) => {
    verifyProfile(req);
    res.json({ liveLayout: store.setProfileSetting(getProfileId(req), "liveLayout", validateLiveLayout(req.body?.liveLayout)) });
  });
  app.post("/api/library/queue", async (req, res) => {
    verifyProfile(req);
    const action = req.body?.action;
    const item = action === "clear" ? null : action === "add" ? await viewableItem(req) : ownedItem(req);
    if (item?.providerType === "remote-media") throw httpError(400, "Temporary videos cannot be saved to a playlist. Play them from your phone remote.");
    if (item && ["series", "folder"].includes(item.type))
      throw httpError(400, "Choose a playable title for your queue.");
    if (
      item?.connectionId &&
      ctx.getConnection(req, item.connectionId).type === "youtube" &&
      (item.type !== "video" || !/^[A-Za-z0-9_-]{11}$/.test(item.id))
    )
      throw httpError(400, "Choose a YouTube video for your playlist.");
    store.updateQueue(getProfileId(req), action, item);
    res.json({ queue: visibleLibrary(req).queue });
  });
}
