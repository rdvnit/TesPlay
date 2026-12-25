import { rateLimit } from "express-rate-limit";
import { randomToken, httpError } from "./security.js";
import { allowed, ratingAge, restricts } from "./parental.js";

const NAMES = { front: "Front screen", rear: "Rear screen", ipad: "iPad", iphone: "iPhone", android: "Android", computer: "Computer" };
const PHASES = ["playing", "paused", "waiting", "ended"];
const STATUSES = ["ok", "catching-up", "tap", "held", "alone"];
const COMMANDS = ["play", "pause", "seek-to", "rate"];
const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const ITEM_FIELDS = ["id", "connectionId", "title", "type", "source", "subtitle", "year", "category", "categoryLabel", "accessCategory", "providerType", "contentKind", "sectionId", "seriesId", "channelId", "duration", "seasonNumber", "episodeNumber", "artwork"];
export const LINK_LIMITS = { followers: 8, screensPerUser: 16, screensPerSession: 4, screens: 4000, leaderMs: 20_000, followerMs: 45_000, idleMs: 45_000, controlMs: 8000, controls: 8 };
const REFUSED = "This title isn’t available on this profile.";
const GONE = "That screen is no longer sharing a video.";

export function mayWatch(rules, item) {
  if (!restricts(rules)) return true;
  if (!allowed(item, rules)) return false;
  return rules.maxAge == null || !["movie", "series", "episode"].includes(item.type) || ratingAge(item.contentRating) !== undefined;
}

export function shareableItem(item, extra = {}) {
  if (["series", "folder"].includes(item.type)) throw httpError(400, "Choose a playable title, rather than a library folder.");
  if (item.providerType === "remote-media") throw httpError(400, "A video sent from your phone can’t be shared with other screens.");
  if (item.playbackUrl && !/^\/api\/(?:radio\/stream|youtube\/resolve)\/[A-Za-z0-9_-]+$/.test(item.playbackUrl)) throw httpError(400, "This video can’t be shared with other screens.");
  const clean = Object.fromEntries(ITEM_FIELDS.filter((key) => item[key] !== undefined).map((key) => [key, item[key]]));
  if (item.playbackUrl) clean.playbackUrl = item.playbackUrl;
  for (const key of ["poster", "backdrop"]) if (/^https:\/\/(?:image\.tmdb\.org|i\.ytimg\.com)\/[^?#]+$/.test(item[key] || "")) clean[key] = item[key];
  if (typeof extra.contentRating === "string") clean.contentRating = extra.contentRating.slice(0, 16);
  if (Array.isArray(extra.genres)) clean.genres = extra.genres.filter((genre) => typeof genre === "string").slice(0, 5).map((genre) => genre.slice(0, 60));
  return clean;
}

export function createLinkedScreens({ now = () => performance.timeOrigin + performance.now(), profileOf, rulesOf, send, limits = {} }) {
  const max = { ...LINK_LIMITS, ...limits };
  const screens = new Map(), rooms = new Map();
  const ofUser = (userId) => [...screens.values()].filter((screen) => screen.userId === userId);
  const label = (screen) => `${NAMES[screen.kind]}${screen.number > 1 ? ` ${screen.number}` : ""}`;
  const push = (screen, data) => send(screen.sessionId, { to: screen.tab, now: now(), ...data });
  const permitted = (room, screen) => {
    const profileId = profileOf(screen);
    if (!profileId) return false;
    const leader = screens.get(room.leader);
    return !!leader && (profileId === leader.profileId || mayWatch(rulesOf(profileId), room.item));
  };

  function view(room, screen, known) {
    const leader = screens.get(room.leader);
    return {
      id: room.id, role: room.leader === screen.key ? "leader" : "follower", seq: room.seq, version: room.version, live: room.live,
      leader: label(leader), state: room.state,
      screens: [leader, ...[...room.followers].map((key) => screens.get(key))].map((member) => ({ id: member.id, name: label(member), leader: member === leader, you: member === screen, status: member === leader ? "ok" : member.status })),
      ...(known === room.version ? {} : { item: room.item, ...(room.sourceId ? { sourceId: room.sourceId } : {}) }),
    };
  }
  function tell(room, { version, skip } = {}) {
    room.seq += 1;
    for (const key of [room.leader, ...room.followers]) {
      const screen = screens.get(key);
      if (!screen || key === skip) continue;
      if (!profileOf(screen)) { forget(screen); if (!rooms.has(room.id)) return; continue; }
      if (key !== room.leader && !permitted(room, screen)) { part(screen, room, "refused"); continue; }
      push(screen, { room: view(room, screen, version ?? room.version) });
    }
  }
  function part(screen, room, reason) {
    room.followers.delete(screen.key);
    screen.room = null;
    if (!reason) return;
    screen.ended = { room: room.id, reason, leader: label(screens.get(room.leader)) };
    if (profileOf(screen)) push(screen, { ended: screen.ended });
  }
  function close(room, reason) {
    for (const key of [...room.followers]) part(screens.get(key), room, reason);
    const leader = screens.get(room.leader);
    if (leader) leader.room = null;
    rooms.delete(room.id);
    announce(room.userId);
  }
  function detach(screen, reason) {
    const room = rooms.get(screen.room);
    if (!room) { screen.room = null; return; }
    if (room.leader === screen.key) return close(room, reason);
    part(screen, room);
    tell(room);
  }
  function forget(screen, reason = "stopped") {
    detach(screen, reason);
    screens.delete(screen.key);
  }
  function prune() {
    const at = now();
    for (const screen of [...screens.values()]) {
      if (!screens.has(screen.key)) continue;
      const room = rooms.get(screen.room), quiet = at - screen.seenAt;
      if (!profileOf(screen)) forget(screen);
      else if (room?.leader === screen.key) { if (quiet > max.leaderMs) forget(screen, "lost"); }
      else if (quiet > (room ? max.followerMs : max.idleMs)) forget(screen);
    }
  }
  function screenFor(who, { tab, kind }) {
    if (typeof tab !== "string" || !/^[a-f0-9]{16,64}$/.test(tab)) throw httpError(400, "This screen could not be recognised. Reload TesPlay.");
    if (!Object.hasOwn(NAMES, kind)) throw httpError(400, "Choose a valid kind of screen.");
    const key = `${who.sessionId}:${tab}`;
    let screen = screens.get(key);
    if (screen && screen.profileId !== who.profileId) detach(screen, "stopped");
    if (!screen) {
      const mine = ofUser(who.userId);
      const idle = (list) => list.filter((entry) => !entry.room).sort((a, b) => a.seenAt - b.seenAt)[0];
      const room = (list, limit) => {
        if (list.length < limit) return;
        const oldest = idle(list);
        if (!oldest) throw httpError(429, "Too many screens are open. Close TesPlay on one of them first.");
        screens.delete(oldest.key);
      };
      room(mine.filter((entry) => entry.sessionId === who.sessionId), max.screensPerSession);
      room(ofUser(who.userId), max.screensPerUser);
      if (screens.size >= max.screens) room([...screens.values()], max.screens);
      const taken = new Set(ofUser(who.userId).filter((entry) => entry.kind === kind).map((entry) => entry.number));
      let number = 1;
      while (taken.has(number)) number += 1;
      screen = { key, id: randomToken(12), sessionId: who.sessionId, userId: who.userId, tab, kind, number, room: null, status: "ok", watching: false, invite: null, ended: null };
      screens.set(key, screen);
    }
    screen.profileId = who.profileId;
    screen.seenAt = now();
    const room = rooms.get(screen.room);
    if (room && room.leader !== screen.key && !permitted(room, screen)) { part(screen, room, "refused"); tell(room); }
    return screen;
  }
  const offers = (screen) => [...rooms.values()].filter((room) => room.userId === screen.userId && room.leader !== screen.key && !room.followers.has(screen.key)).map((room) => {
    const visible = permitted(room, screen);
    return { id: room.id, name: label(screens.get(room.leader)), live: visible && room.live, title: visible ? room.item.title : null, ...(visible && room.item.type === "episode" && room.item.subtitle ? { subtitle: room.item.subtitle } : {}) };
  });
  const others = (screen) => ofUser(screen.userId).filter((entry) => entry !== screen && (!entry.room || entry.room !== screen.room)).map((entry) => ({ id: entry.id, name: label(entry), watching: entry.watching }));
  function announce(userId) {
    for (const screen of ofUser(userId)) if (!screen.room && profileOf(screen)) push(screen, { offers: offers(screen) });
  }
  function ledRoom(screen) {
    const room = rooms.get(screen.room);
    if (!room || room.leader !== screen.key) throw httpError(409, "Turn on sharing first.");
    return room;
  }
  function setState(room, state) {
    const at = now();
    room.state = { phase: state.phase, position: state.position, rate: state.rate, at: Number.isFinite(state.at) ? Math.min(at, Math.max(at - 3000, state.at)) : at };
    if (typeof state.live === "boolean") room.live = room.item.type === "live" || state.live;
  }
  function setItem(room, item, sourceId) {
    room.item = item;
    room.sourceId = sourceId;
    room.live = item.type === "live";
    room.version += 1;
    room.controls = [];
    for (const key of [...room.followers]) if (!permitted(room, screens.get(key))) part(screens.get(key), room, "refused");
  }
  function takeEnded(screen) {
    const ended = screen.ended;
    screen.ended = null;
    return ended ? { ended } : {};
  }

  function join(screen, roomId) {
    const room = rooms.get(roomId);
    if (!room || room.userId !== screen.userId) throw httpError(404, GONE);
    if (room.leader === screen.key) throw httpError(409, "This screen is already sharing this video.");
    if (!permitted(room, screen)) throw httpError(403, REFUSED);
    if (!room.followers.has(screen.key)) {
      if (room.followers.size >= max.followers) throw httpError(429, `At most ${max.followers} screens can watch along.`);
      detach(screen, "stopped");
      room.followers.add(screen.key);
      screen.room = room.id;
      screen.status = "catching-up";
    }
    screen.ended = null; screen.invite = null;
    tell(room, { skip: screen.key });
    return room;
  }

  return {
    screenFor, prune,
    here(screen, watching) {
      prune();
      screen.watching = watching;
      const invite = screen.invite;
      screen.invite = null;
      const room = rooms.get(screen.room);
      return { now: now(), offers: offers(screen), screens: others(screen), room: room ? view(room, screen) : null, ...(invite && rooms.has(invite) ? { invite } : {}), ...takeEnded(screen) };
    },
    share(screen, item, sourceId, state) {
      prune();
      detach(screen, "stopped");
      const room = { id: randomToken(18), userId: screen.userId, leader: screen.key, followers: new Set(), seq: 1, version: 0, controls: [], nextControl: 1 };
      setItem(room, item, sourceId);
      setState(room, state);
      rooms.set(room.id, room);
      screen.room = room.id; screen.ended = null;
      announce(screen.userId);
      return { now: now(), room: view(room, screen) };
    },
    join(screen, roomId) {
      prune();
      return { now: now(), room: view(join(screen, roomId), screen) };
    },
    beat(screen, { room: roomId, version, ack, status, state, item, sourceId }) {
      let room = rooms.get(screen.room);
      if (room && room.id !== roomId) room = null;
      if (!room && !screen.ended && rooms.has(roomId) && !state) {
        try { room = join(screen, roomId); }
        catch (error) { return { now: now(), room: null, ended: { room: roomId, reason: error.status === 403 ? "refused" : "lost", leader: "" } }; }
      }
      if (!room) return { now: now(), room: null, ...takeEnded(screen) };
      if (room.leader === screen.key) {
        const previous = room.version;
        if (item) setItem(room, item, sourceId);
        if (state) { setState(room, state); tell(room, { version: item ? previous : undefined, skip: screen.key }); }
        if (item) announce(screen.userId);
        const at = now();
        room.controls = room.controls.filter((control) => control.n > (ack ?? 0) && at - control.at < max.controlMs);
        return { now: at, room: view(room, screen, room.version), controls: room.controls };
      }
      if (status && status !== screen.status) { screen.status = status; tell(room, { skip: screen.key }); }
      return { now: now(), room: view(room, screen, version) };
    },
    control(screen, command, value) {
      const room = rooms.get(screen.room);
      if (!room) throw httpError(404, GONE);
      if (room.live) throw httpError(409, "Live TV has no shared controls.");
      const control = { n: room.nextControl, command, ...(value === undefined ? {} : { value }), at: now() };
      room.nextControl += 1;
      room.controls = [...room.controls, control].slice(-max.controls);
      push(screens.get(room.leader), { controls: [control], controlsFor: room.id });
      return { ok: true };
    },
    invite(screen, id) {
      prune();
      const room = ledRoom(screen), target = ofUser(screen.userId).find((entry) => entry.id === id);
      if (!target || target === screen) throw httpError(404, "That screen is no longer open.");
      if (room.followers.has(target.key)) return { ok: true };
      if (rooms.get(target.room)?.leader === target.key) throw httpError(409, "That screen is sharing its own video.");
      if (room.followers.size >= max.followers) throw httpError(429, `At most ${max.followers} screens can watch along.`);
      if (!permitted(room, target)) throw httpError(403, "This title isn’t available on the profile that screen uses.");
      target.invite = room.id;
      push(target, { offers: offers(target), invite: room.id });
      return { ok: true };
    },
    remove(screen, id) {
      const room = ledRoom(screen), key = [...room.followers].find((entry) => screens.get(entry).id === id);
      if (key) { part(screens.get(key), room, "removed"); tell(room, { skip: screen.key }); }
      return { now: now(), room: view(room, screen, room.version) };
    },
    leave(screen, closing) {
      if (closing) forget(screen);
      else detach(screen, "stopped");
      return { ok: true };
    },
    closeSession(sessionId) {
      for (const screen of [...screens.values()]) if (screen.sessionId === sessionId) forget(screen);
    },
    size: () => ({ screens: screens.size, rooms: rooms.size }),
    clear() { screens.clear(); rooms.clear(); },
  };
}

function cleanState(value) {
  if (!value || typeof value !== "object" || !PHASES.includes(value.phase)) throw httpError(400, "Choose a valid playback state.");
  const { position, rate, at, live } = value;
  if (!Number.isFinite(position) || position < 0 || position > 604800 || !Number.isFinite(rate) || rate < 0.25 || rate > 4 || (at != null && !Number.isFinite(at)) || (live !== undefined && typeof live !== "boolean"))
    throw httpError(400, "Playback state contains an invalid value.");
  return { phase: value.phase, position, rate, at: at ?? undefined, live };
}
function cleanId(value, message = GONE) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(value)) throw httpError(404, message);
  return value;
}
function cleanCount(value) {
  if (value == null) return undefined;
  if (!Number.isSafeInteger(value) || value < 0) throw httpError(400, "Playback state contains an invalid value.");
  return value;
}

export function registerLinkedScreenRoutes(app, { store, getProfileId, checkItem, send, limits, now }) {
  const links = createLinkedScreens({
    now, limits, send,
    rulesOf: (profileId) => store.parentalOf(profileId),
    profileOf(screen) {
      const row = store.sessionById(screen.sessionId);
      return row && row.user_id === screen.userId && row.scope === "full" && row.device_mode !== "remote" ? row.profile_id : null;
    },
  });
  const limit = (windowMs, count) => rateLimit({
    windowMs, limit: count, standardHeaders: "draft-8", legacyHeaders: false,
    keyGenerator: (req) => req.session.id,
    message: { error: "Linked screens are sending too much at once. Wait a moment." },
  });
  const sweep = setInterval(() => links.prune(), 2000);
  sweep.unref();
  const screenOf = (req) => links.screenFor({ sessionId: req.session.id, userId: req.user.id, profileId: getProfileId(req) }, { tab: req.body?.tab, kind: req.body?.kind });
  const itemOf = async (req) => shareableItem(await checkItem(req), req.body.item);
  const sourceOf = (req) => {
    const { sourceId } = req.body;
    if (sourceId == null) return undefined;
    if (typeof sourceId !== "string" || !/^(auto|[a-f0-9]{32})$/.test(sourceId)) throw httpError(400, "Choose a valid playback source.");
    return sourceId;
  };
  app.use("/api/linked-screens", (req, _res, next) => req.session.scope === "remote" || req.session.deviceMode === "remote" ? next(httpError(403, "This browser is being used as a remote.")) : next());
  app.post("/api/linked-screens/here", limit(60_000, 90), (req, res) => {
    if (typeof req.body?.watching !== "boolean") throw httpError(400, "Choose whether this screen is playing.");
    res.json(links.here(screenOf(req), req.body.watching));
  });
  app.post("/api/linked-screens/share", limit(60_000, 30), async (req, res) => {
    const item = await itemOf(req), sourceId = sourceOf(req), state = cleanState(req.body.state);
    res.json(links.share(screenOf(req), item, sourceId, state));
  });
  app.post("/api/linked-screens/join", limit(60_000, 30), (req, res) => {
    const id = cleanId(req.body?.room);
    res.json(links.join(screenOf(req), id));
  });
  app.post("/api/linked-screens/beat", limit(10_000, 120), async (req, res) => {
    const { body } = req, room = cleanId(body?.room);
    if (body.status !== undefined && !STATUSES.includes(body.status)) throw httpError(400, "Choose a valid playback state.");
    const beat = {
      room, version: cleanCount(body.version), ack: cleanCount(body.ack), status: body.status,
      ...(body.state ? { state: cleanState(body.state) } : {}),
      ...(body.state && body.item ? { item: await itemOf(req), sourceId: sourceOf(req) } : {}),
    };
    res.json(links.beat(screenOf(req), beat));
  });
  app.post("/api/linked-screens/control", limit(10_000, 60), (req, res) => {
    const { command, value } = req.body || {};
    if (!COMMANDS.includes(command)) throw httpError(400, "Unknown command for linked screens.");
    if (command === "seek-to" && (!Number.isFinite(value) || value < 0 || value > 604800)) throw httpError(400, "Choose a valid playback position.");
    if (command === "rate" && !RATES.includes(value)) throw httpError(400, "Choose a supported playback speed.");
    res.json(links.control(screenOf(req), command, ["seek-to", "rate"].includes(command) ? value : undefined));
  });
  app.post("/api/linked-screens/invite", limit(60_000, 30), (req, res) => {
    const id = cleanId(req.body?.screen, "That screen is no longer open.");
    res.json(links.invite(screenOf(req), id));
  });
  app.post("/api/linked-screens/remove", limit(60_000, 30), (req, res) => {
    const id = cleanId(req.body?.screen, "That screen is no longer open.");
    res.json(links.remove(screenOf(req), id));
  });
  app.post("/api/linked-screens/leave", limit(60_000, 60), (req, res) => res.json(links.leave(screenOf(req), req.body.closing === true)));
  return {
    closeSession: links.closeSession,
    size: links.size,
    close() { clearInterval(sweep); links.clear(); },
  };
}
