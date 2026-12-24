import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/index.js";
import { deviceYouTubeAccount } from "../server/google-auth.js";
import { registerYouTubeBrowser } from "../server/youtube-browser.js";

const password = "test password for sharing";
async function fixture(t, remoteData) {
  const dataDir = await mkdtemp(join(tmpdir(), "tesplay-sharing-"));
  const instance = await createApp({ dataDir, setupToken: "fixture-owner-setup", quiet: true, providerDependencies: { remoteData } });
  const server = instance.app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); instance.close(); await rm(dataDir, { recursive: true, force: true }); });
  const client = () => {
    let cookie = "";
    return async (path, body) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, { method: body ? "POST" : "GET", headers: { cookie, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body && JSON.stringify(body) });
      if (response.headers.get("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
      return { status: response.status, data: await response.json() };
    };
  };
  const owner = client(), member = client();
  const { data } = await owner("/auth/setup", { name: "Owner", username: "owner_name", password, setupToken: "fixture-owner-setup" });
  const share = async (type, config, kinds) => {
    const c = instance.store.saveConnection(data.user.id, { type, name: type, config });
    await owner("/accounts", { name: "Passenger", username: "passenger", password, grants: [{ connectionId: c.id, kinds, sections: null, categories: null }] });
    const login = await member("/auth/login", { username: "passenger", password });
    assert.equal(login.status, 200);
    return { c, profileId: login.data.activeProfileId };
  };
  return { ...instance, owner, member, share, ownerProfile: data.activeProfileId };
}

const CHANNEL = "UC" + "a".repeat(22), UPLOADS = "UU" + "a".repeat(22);
const privacy = { publicvid01: "public", privatevid1: "private", unlistedvid: "unlisted" };
const titles = (r) => r.data.items.map((i) => i.id);

test("a shared YouTube source keeps the owner's pages, playlists and private videos to the owner", async (t) => {
  let statusFails = false;
  const f = await fixture(t, async (input, options) => {
    assert.equal(options.headers.Authorization, "Bearer fixture");
    const u = new URL(input), kind = u.pathname.split("/").at(-1), id = u.searchParams.get("id");
    const snippet = (video) => ({ title: `Title ${video}`, channelId: CHANNEL });
    if (kind === "subscriptions") return { items: [{ snippet: { title: "Owner's channel", resourceId: { channelId: CHANNEL } } }] };
    if (kind === "playlists") return u.searchParams.get("mine") ? { items: [{ id: "PLprivate00", snippet: { title: "Owner's playlist" } }] }
      : { items: { PLpublic000: "public", PLprivate00: "private", PLunlisted0: "unlisted" }[id] ? [{ id, status: { privacyStatus: { PLpublic000: "public", PLprivate00: "private", PLunlisted0: "unlisted" }[id] } }] : [] };
    if (kind === "channels") return { items: [{ contentDetails: { relatedPlaylists: { uploads: UPLOADS } } }] };
    if (kind === "playlistItems") return { items: Object.keys(privacy).map((video) => ({ contentDetails: { videoId: video }, snippet: snippet(video) })) };
    if (kind === "search") return { items: u.searchParams.get("type") === "channel" ? [] : Object.keys(privacy).map((video) => ({ id: { videoId: video }, snippet: snippet(video) })) };
    if (kind === "videos") {
      const wantsStatus = u.searchParams.get("part").includes("status");
      if (wantsStatus && statusFails) throw Object.assign(new Error("quota"), { status: 502 });
      return { items: id.split(",").map((video) => ({ id: video, contentDetails: { duration: "PT5M" }, ...(wantsStatus ? { status: { privacyStatus: privacy[video] } } : {}) })) };
    }
    throw new Error("Unexpected " + u.pathname);
  });
  const { c } = await f.share("youtube", { authMode: "oauth", oauthClient: "device", googleSub: "owner-sub", accessToken: "fixture", refreshToken: "fixture", expiresAt: Date.now() + 3600000 }, ["video"]);
  const base = `/youtube/${c.id}`;
  await f.owner("/library/stars", { connectionId: c.id, kind: "channel", id: CHANNEL, title: "Star" });
  await f.member("/library/stars", { connectionId: c.id, kind: "channel", id: CHANNEL, title: "Star" });
  const everything = Object.keys(privacy);
  // The owner goes first so that their answers are in every cache.
  for (const path of ["subscriptions", "playlists", "latest", "feed"]) assert.equal((await f.owner(`${base}/${path}`)).status, 200, path);
  const lists = [`${base}/channel/${CHANNEL}/videos`, `${base}/playlist/PLpublic000/videos`, `${base}/search?q=film`, `/catalog?connectionId=${c.id}&q=film`];
  for (const path of [...lists, `${base}/playlist/PLprivate00/videos`]) assert.deepEqual(titles(await f.owner(path)), everything, path);

  for (const path of ["subscriptions", "playlists", "latest", "feed"]) {
    const answer = await f.member(`${base}/${path}`);
    assert.equal(answer.status, 403, path); assert.match(answer.data.error, /shared with you/);
  }
  for (const path of lists) {
    const answer = await f.member(path);
    assert.deepEqual(titles(answer), ["publicvid01"], path);
    assert.equal(answer.data.items[0].duration, 300);
  }
  const refused = [];
  for (const id of ["PLprivate00", "PLunlisted0", "PLunknown00", "LL" + "a".repeat(22)]) refused.push(await f.member(`${base}/playlist/${id}/videos`));
  assert.ok(refused.every((r) => r.status === 404 && r.data.error === refused[0].data.error));

  statusFails = true;
  delete privacy.publicvid01; privacy.publicvid02 = "public";
  assert.equal((await f.member(`${base}/playlist/PLpublic000/videos?pageToken=second`)).status, 502, "no answer about privacy means no videos");
  assert.equal((await f.owner(`${base}/playlist/PLpublic000/videos?pageToken=second`)).data.items.length, 3);
});

test("a member's own YouTube account opens their own pages on a shared source", async () => {
  const routes = {};
  let account = { accessToken: "member", accountId: "member-sub" };
  registerYouTubeBrowser({ get: (path, handler) => { routes[path] = handler; } }, {
    connection: () => ({ id: "yt", type: "youtube", shared: true, config: { authMode: "oauth", refreshToken: "owner" } }),
    request: async () => ({ items: [] }), route: (fn) => fn, art: () => undefined, cached: (_key, get) => get(), cacheKey: () => "yt",
    library: () => ({ progress: [] }), account: async () => account,
  });
  const open = (path) => { let body; return routes[`/api/youtube/:connectionId/${path}`]({ params: { connectionId: "yt" }, query: {} }, { json: (value) => { body = value; } }).then(() => body); };
  assert.deepEqual((await open("subscriptions")).channels, []);
  account = null;
  await assert.rejects(open("subscriptions"), { status: 403 });
  const hook = deviceYouTubeAccount(async () => "token"), c = { type: "youtube", config: { oauthClient: "device", refreshToken: "r", googleSub: "owner-sub" } };
  assert.equal((await hook({}, c)).accountId, "owner-sub");
  assert.equal(await hook({}, { ...c, shared: true }), null, "the owner's sign-in is not the member's");
});

test("a shared Plex source neither records on the owner's account nor shows the owner's progress", async (t) => {
  const calls = [];
  const film = { ratingKey: "11", type: "movie", title: "Film", librarySectionID: "6", duration: 120000, viewOffset: 45000, lastViewedAt: 1790000000, viewCount: 1, userRating: 9, Media: [{ container: "mp4", videoCodec: "h264", audioCodec: "aac", Part: [{ id: "1", key: "/library/parts/11/file.mp4", Stream: [] }] }] };
  const hub = (title, hubIdentifier, key) => ({ title, hubIdentifier, key, Metadata: [film] });
  const f = await fixture(t, async (input, options) => {
    const u = new URL(input), at = u.pathname;
    calls.push({ at, token: options.headers["X-Plex-Token"] });
    if (at.startsWith("/:/")) return "";
    let data = { Metadata: [film], totalSize: 1 };
    if (at === "/library/sections") data = { Directory: [{ key: "6", title: "Movies", type: "movie" }] };
    if (at === "/hubs/sections/6") data = { Hub: [
      hub("Recently Added", "movie.recentlyadded.6", "/library/sections/6/all?sort=addedAt:desc"), hub("Leaving soon", "custom.collection.6.9", "/library/collections/9/children"),
      hub("Continue Watching", "movie.inprogress.6", "/hubs/sections/6/continueWatching/items"), hub("On Deck", undefined, "/library/sections/6/onDeck"),
      hub("Recently Viewed", "movie.recentlyviewed.6", "/library/sections/6/all?sort=lastViewedAt:desc"), hub("Top Unwatched", "movie.topunwatched.6", "/library/sections/6/all?unwatched=1"),
      hub("More in Comedy", "movie.genre.6", "/library/sections/6/all?genre=1"),
    ] };
    return JSON.stringify({ MediaContainer: data });
  });
  const { c, profileId } = await f.share("plex", { url: "https://plex.example.test", token: "owner-token", userToken: "owner-account" }, ["movie"]);
  const folder = Buffer.from("/library/sections/6/all").toString("base64url");
  const paths = [`/catalog?connectionId=${c.id}&parentId=${folder}`, `/plex/${c.id}/hubs?sectionId=6`, `/plex/${c.id}/continuity`, `/playback/options?connectionId=${c.id}&itemId=11&kind=movie`, `/playback?connectionId=${c.id}&itemId=11&kind=movie`];
  for (const path of paths) assert.match(JSON.stringify((await f.owner(path)).data), /"resumeSeconds":45/, path);
  assert.match(JSON.stringify((await f.owner(paths[0])).data), /"watched":true/);
  const ownHubs = (await f.owner(paths[1])).data.hubs;
  assert.deepEqual(ownHubs.map((h) => h.title), ["Watchlist", "Recently Added", "Leaving soon", "Continue Watching", "On Deck", "Recently Viewed", "Top Unwatched", "More in Comedy", "All Movies"]);

  for (const path of paths) {
    const answer = await f.member(path);
    assert.equal(answer.status, 200, path);
    assert.doesNotMatch(JSON.stringify(answer.data), /resumeSeconds|"watched"|viewOffset|viewCount|userRating/, path);
  }
  assert.deepEqual((await f.member(paths[1])).data.hubs.map((h) => h.title), ["Recently Added", "Leaving soon", "All Movies"]);
  const status = Object.fromEntries(await Promise.all(ownHubs.map(async (h) => [h.title, (await f.member(`/plex/${c.id}/list?listId=${encodeURIComponent(h.id)}`)).status])));
  assert.equal(status.Watchlist, 403); assert.equal(status["On Deck"], 403); assert.equal(status["Recently Added"], 200);

  const item = (await f.member(paths[0])).data.items[0];
  const report = (who, seconds, state) => who("/library/progress", { item, seconds, duration: 120, state });
  calls.length = 0;
  for (const [seconds, state] of [[30, "playing"], [120, "stopped"], [0, "reset"], [55, "paused"]]) assert.deepEqual((await report(f.member, seconds, state)).data, { ok: true });
  assert.deepEqual(calls, [], "nothing reaches Plex");
  const saved = (await f.member("/library/state")).data.progress;
  assert.deepEqual(saved.map((p) => [p.item.id, p.seconds]), [["11", 55]]);
  await report(f.owner, 120, "stopped");
  assert.deepEqual(calls.map((x) => x.at), ["/library/metadata/11", "/:/timeline", "/:/scrobble"]);

  const ownerId = f.store.findUser("owner_name").id;
  f.store.saveConnection(ownerId, { id: c.id, config: { ...f.store.getConnection(ownerId, c.id).config, profileTokens: { [profileId]: { token: "member-plex" } } } });
  calls.length = 0;
  await report(f.member, 60, "paused");
  assert.ok(calls.some((x) => x.at === "/:/timeline"));
  assert.ok(calls.every((x) => x.token === "member-plex"), "a member with their own Plex profile keeps syncing to it");
  assert.match(JSON.stringify((await f.member(paths[4])).data), /"resumeSeconds":45/);
});

test("on a shared Plex source that converts, a member can't change the owner's audio track", async (t) => {
  const puts = [];
  const track = (id, languageCode, selected) => ({ id, streamType: 2, codec: "aac", languageCode, displayTitle: languageCode, selected });
  const film = { ratingKey: "11", type: "movie", title: "Film", librarySectionID: "6", duration: 120000, Media: [{ container: "mp4", videoCodec: "h264", audioCodec: "aac", Part: [{ id: "50", key: "/library/parts/50/file.mp4", Stream: [track("61", "eng", 0), track("62", "nld", 1)] }] }] };
  const f = await fixture(t, async (input, options) => {
    if (options.method === "PUT") puts.push(new URL(input).searchParams.get("audioStreamID"));
    return JSON.stringify({ MediaContainer: { Metadata: [film] } });
  });
  const { c } = await f.share("plex", { url: "https://plex.example.test", token: "owner-token" }, ["movie"]);
  const at = `connectionId=${c.id}&itemId=11&kind=movie`, choices = async (who) => (await who(`/playback/options?${at}`)).data.audio.map((a) => a.id);
  assert.deepEqual(await choices(f.member), ["plex-audio-61", "plex-audio-62"], "the original file keeps every track");
  for (const name of ["owner_name", "passenger"]) f.store.savePreferences(f.store.findUser(name).id, { plexDirectPlay: false });
  assert.deepEqual(await choices(f.member), ["plex-audio-62"]);
  assert.equal((await f.member(`/playback?${at}&audioTrackId=plex-audio-61`)).status, 400);
  const own = await f.member(`/playback?${at}&audioTrackId=plex-audio-62`);
  assert.equal(own.status, 200); assert.equal(own.data.selectedAudioTrackId, "plex-audio-62");
  assert.deepEqual(puts, []);
  assert.equal((await f.owner(`/playback?${at}&audioTrackId=plex-audio-61`)).status, 200);
  assert.deepEqual(puts, ["61"]);
});

for (const type of ["jellyfin", "emby", "silo"]) test(`a shared ${type} source neither records on the owner's user nor shows their progress`, async (t) => {
  const id = "a".repeat(32), user = "b".repeat(32), writes = [];
  const film = { Id: id, Type: "Movie", Name: "Film", RunTimeTicks: 1_200_000_000, UserData: { PlaybackPositionTicks: 450_000_000, Played: true }, MediaSources: [{ Id: "c".repeat(32), Container: "mp4", MediaStreams: [{ Type: "Video", Codec: "h264", Index: 0, Height: 720, Width: 1280 }, { Type: "Audio", Codec: "aac", Index: 1 }] }] };
  const f = await fixture(t, async (input, options) => {
    const at = new URL(input).pathname;
    if (at === "/Items") return { Items: [film], TotalRecordCount: 1 };
    if (at.startsWith("/MediaSegments/")) return { Items: [] };
    writes.push(at); return "";
  });
  const { c } = await f.share(type, { url: "https://media.example.test", accessToken: "owner-token", userId: user, deviceId: "d".repeat(32) }, ["movie"]);
  const paths = [`/catalog?connectionId=${c.id}&parentId=jellyfin:movies`, `/playback/options?connectionId=${c.id}&itemId=${id}&kind=movie`, `/playback?connectionId=${c.id}&itemId=${id}&kind=movie`];
  for (const path of paths) {
    const [own, theirs] = [await f.owner(path), await f.member(path)];
    assert.match(JSON.stringify(own.data), /"resumeSeconds":45/, path);
    assert.equal(theirs.status, 200, path);
    assert.doesNotMatch(JSON.stringify(theirs.data), /resumeSeconds|"watched"/, path);
  }
  const folders = async (who) => (await who(`/catalog?connectionId=${c.id}`)).data.items.map((i) => i.id);
  assert.ok((await folders(f.owner)).includes("jellyfin:resume"));
  assert.deepEqual(await folders(f.member), ["jellyfin:movies", "jellyfin:collections"]);
  for (const list of ["resume", "favorites"]) assert.equal((await f.member(`/catalog?connectionId=${c.id}&parentId=jellyfin:${list}`)).status, 403);
  const item = (await f.member(paths[0])).data.items[0];
  writes.length = 0;
  for (const state of ["playing", "stopped", "reset", "paused"]) assert.deepEqual((await f.member("/library/progress", { item, seconds: 55, duration: 120, state })).data, { ok: true });
  assert.equal((await f.member("/library/favorites", { item })).data.favorites.length, 1);
  assert.deepEqual(writes, [], "nothing reaches the server");
  assert.deepEqual((await f.member("/library/state")).data.progress.map((p) => p.seconds), [55]);
  assert.equal((await f.owner("/library/progress", { item, seconds: 60, duration: 120, state: "playing" })).status, 200);
  assert.deepEqual(writes, ["/Sessions/Playing"]);
});

test("a shared Channels DVR source keeps the owner's place in a recording", async (t) => {
  const calls = [];
  const film = { id: "7", title: "Film", duration: 120, playback_time: 45, watched: true };
  const f = await fixture(t, async (input, options) => { calls.push([options.method || "GET", new URL(input).pathname]); return new URL(input).pathname.startsWith("/api/v1/movies") ? [film] : film; });
  const { c } = await f.share("channels", { url: "https://dvr.example.test" }, ["movie"]);
  const item = { id: "movie:7", connectionId: c.id, type: "movie", title: "Film", source: "channels", providerType: "channels" };
  assert.deepEqual((await f.member("/library/progress", { item, seconds: 55, duration: 120, state: "stopped" })).data, { ok: true });
  assert.ok(!calls.some(([method]) => method === "PUT"));
});
