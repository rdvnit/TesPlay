import { defaultParental } from "./parental.js";
import { initializeStoreSchema } from "./store-schema.js";
import { renameOldDatabase } from "./database-file.js";
import { installBrowserSessions } from './browser-sessions.js';
import { validatePlayerPreferences, defaultPlayerPreferences } from './player-preferences.js';
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, chmodSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { allows } from "./access.js";
import { networkAddress } from "./media.js";
import { categoryLoaded, isIptv } from './iptv-selection.js';
import { FREE_TV_ID, freeTvConnection } from './free-tv.js';
import {
  loadEncryptionKey,
  encryptJSON,
  decryptJSON,
  repeatableNonce,
  hashToken,
  httpError,
  SESSION_LIFETIME_MS,
  SESSION_RENEW_AFTER_MS,
} from "./security.js";

const publicUser = (user) =>
  user ? { id: user.id, name: user.name, username: user.username, email: user.email, role: user.role || "owner", disabled: Boolean(user.disabled), canManageConnections:!user.disabled } : null;
const publicProfile = (profile) => ({
  id: profile.id,
  name: profile.name,
  color: profile.color,
});
const descriptions = {
  xtream: "Live TV, movies & series",
  m3u: "Your IPTV playlist",
  plex: "Your personal media server",
  drive: "Your Google Drive library",
  local: "Local & mounted network files",
  stremio: 'Your Stremio addons, movies & series',
  youtube: "YouTube videos & channels",
  emby: "Your Emby media server",
  silo: "Your Silo media server",
};
const connectionAddresses = (config) => [config?.url, config?.guideUrl].flatMap((url) => {
  try { return url ? [networkAddress(url)] : []; } catch { return []; }
});
const itemKey = (item) =>
  `${item.connectionId ?? "public"}:${item.type}:${item.id}`;

const CHANNEL_USE_HALF_LIFE_MS = 30 * 24 * 60 * 60 * 1000;
const channelUseKept = (row, now) => 0.5 ** (Math.max(0, now - row.updated_at) / CHANNEL_USE_HALF_LIFE_MS);
const roundedUse = ({ plays, seconds }) => ({ plays: Math.round(plays * 100) / 100, seconds: Math.round(seconds) });

export function createStore({ dataDir = resolve("data"), encryptionKey } = {}) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const key = loadEncryptionKey(dataDir, encryptionKey);
  const dbPath = renameOldDatabase(dataDir);
  const db = new DatabaseSync(dbPath);
  chmodSync(dbPath, 0o600);
  initializeStoreSchema(db, { itemKey });
  db.exec("CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const freeTvEnabled = () => db.prepare("SELECT value FROM app_settings WHERE key='freeTv'").get()?.value !== 'off';
  const writePlayerPreferences = (profileId, value) => db.prepare(
    'INSERT INTO profile_player_preferences (profile_id,subtitle_language,subtitles_enabled,audio_language,quality_id) VALUES (?,?,?,?,?) ON CONFLICT(profile_id) DO UPDATE SET subtitle_language=excluded.subtitle_language,subtitles_enabled=excluded.subtitles_enabled,audio_language=excluded.audio_language,quality_id=excluded.quality_id',
  ).run(profileId, value.subtitleLanguage, Number(value.subtitlesEnabled), value.audioLanguage, value.qualityId);
  const browsers = installBrowserSessions(db, parentalOf);
  const statements = new Map(), prepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    let statement = statements.get(sql);
    if (!statement) statements.set(sql, statement = prepare(sql));
    return statement;
  };
  const iptvConfigs = new Map();
  function connectionConfig(row) {
    const read = () => decryptJSON(row.encrypted_config, key, `${row.user_id}:${row.id}`);
    if (!isIptv(row)) return read();
    const version = Buffer.from(row.encrypted_config.slice(0, 40), "base64"), known = iptvConfigs.get(row.id);
    if (known?.version.equals(version)) return known.config;
    const config = Object.freeze(read());
    iptvConfigs.set(row.id, { version, config });
    if (iptvConfigs.size > 20) iptvConfigs.delete(iptvConfigs.keys().next().value);
    return config;
  }

  function profiles(userId) {
    return db
      .prepare("SELECT * FROM profiles WHERE user_id=? ORDER BY created_at,id")
      .all(userId)
      .map((p) => ({ ...publicProfile(p), ...parentalOf(p.id) }));
  }
  const openProfileId = (userId) => profiles(userId).find((profile) => !profile.locked)?.id ?? null;
  function parentalOf(profileId) { return { ...defaultParental(), ...profileSetting(profileId, "parental") }; }
  function setupRequired() {
    return !db.prepare("SELECT id FROM users LIMIT 1").get();
  }
  function createOwner({ name, email, username, passwordHash, playbackDefaults = defaultPlayerPreferences }) {
    const defaults = validatePlayerPreferences(playbackDefaults);
    if (!setupRequired())
      throw httpError(
        409,
        "This server already has an owner. Sign in instead.",
      );
    const id = randomUUID();
    const profileId = randomUUID();
    const timestamp = new Date().toISOString();
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!setupRequired())
        throw httpError(
          409,
          "This server already has an owner. Sign in instead.",
        );
      db.prepare(
        "INSERT INTO users (id,name,username,email,password_hash,created_at) VALUES (?,?,?,?,?,?)",
      ).run(id, name, username || email.split("@")[0], email || null, passwordHash, timestamp);
      db.prepare(
        "INSERT INTO profiles (id,user_id,name,color,created_at) VALUES (?,?,?,?,?)",
      ).run(profileId, id, name, "#d6ff5f", timestamp);
      writePlayerPreferences(profileId, defaults);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return publicUser(db.prepare("SELECT * FROM users WHERE id=?").get(id));
  }
  function createSession(userId, token, options = {}) {
    db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(Date.now());
    const session = {
      id: randomUUID(),
      profileId: options.profileId || openProfileId(userId),
      userId,
      expiresAt: Date.now() + SESSION_LIFETIME_MS,
    };
    db.prepare(
      "INSERT INTO sessions (id,token_hash,user_id,profile_id,expires_at) VALUES (?,?,?,?,?)",
    ).run(
      session.id,
      hashToken(token),
      userId,
      session.profileId,
      session.expiresAt,
    );
    browsers.recordBrowser(session.id, options);
    return { ...session, scope: options.scope || "full", deviceMode: options.scope === "remote" ? "remote" : "browser", remoteRoomId: options.roomId || null };
  }
  function renewSession(session) {
    const now = Date.now();
    if (session.expiresAt - now > SESSION_LIFETIME_MS - SESSION_RENEW_AFTER_MS) return false;
    session.expiresAt = now + SESSION_LIFETIME_MS;
    db.prepare("UPDATE sessions SET expires_at=? WHERE id=?").run(session.expiresAt, session.id);
    return true;
  }
  function getSession(token) {
    if (typeof token !== "string" || token.length < 32 || token.length > 128)
      return null;
    const row = db
      .prepare(
        "SELECT s.id AS session_id,s.profile_id,s.expires_at,s.scope AS session_scope,s.device_mode,s.remote_room_id,s.parent_session_id,u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND u.disabled=0",
      )
      .get(hashToken(token), Date.now());
    if (!row) return null;
    const screen = row.remote_room_id ? browsers.screenById(row.remote_room_id) : null;
    if (row.session_scope === 'remote' && (!screen || screen.user_id !== row.id || screen.host_session_id !== row.parent_session_id)) return null;
    let profileId = screen && row.device_mode === 'remote' ? screen.profile_id : row.profile_id;
    if (!profileId) {
      profileId = openProfileId(row.id);
      if (profileId) db.prepare("UPDATE sessions SET profile_id=? WHERE id=?").run(
        profileId,
        row.session_id,
      );
    }
    return {
      user: publicUser(row),
      session: {
        id: row.session_id,
        userId: row.id,
        profileId,
        expiresAt: row.expires_at,
        scope: row.session_scope,
        deviceMode: row.device_mode,
        remoteRoomId: screen?.id || null,
      },
    };
  }
  function publicConnection(row, config = isIptv(row) || row.type === "youtube" ? connectionConfig(row) : undefined) {
    let authorization = {};
    if (isIptv(row)) {
      if (Object.hasOwn(config, 'loadedCategories')) authorization.loadedCategories = config.loadedCategories;
    }
    if (row.type === "youtube") {
      authorization = {
        authMode:
          config.authMode === "apiKey" || config.authMode === "oauth"
            ? config.authMode
            : config.refreshToken
              ? "oauth"
              : "apiKey",
        oauthAuthorized: Boolean(config.refreshToken),
        ...(config.oauthClient === "device" ? { googleDeviceSignIn: true } : {}),
        ...(config.homeRefreshToken ? { youtubeHome: true } : {}),
      };
    }
    return {
      id: row.id,
      type: row.type,
      name: row.name,
      createdAt: row.created_at,
      configured: true,
      summary: descriptions[row.type] ?? "Connected media source",
      ...authorization,
    };
  }
  function getConnection(userId, id) {
    const row = db
      .prepare("SELECT * FROM connections WHERE id=? AND user_id=?")
      .get(String(id), userId);
    if (!row) throw httpError(404, "That connection was not found.");
    const config = connectionConfig(row);
    return { ...publicConnection(row, config), config, privateHosts: privateHosts(userId, config, row.id) };
  }
  function listConnections(userId, decrypted = false) {
    const rows = db
      .prepare(
        "SELECT * FROM connections WHERE user_id=? ORDER BY created_at,id",
      )
      .all(userId);
    return rows.map((row) =>
      decrypted ? getConnection(userId, row.id) : publicConnection(row),
    );
  }
  function saveConnection(userId, value) {
    const existing = value.id ? getConnection(userId, value.id) : null;
    const id = existing?.id ?? randomUUID();
    const config = existing
      ? { ...existing.config, ...(value.config ?? {}) }
      : value.config;
    const type = existing?.type ?? value.type;
    const name = value.name ?? existing?.name ?? type;
    const encrypted = encryptJSON(config, key, `${userId}:${id}`);
    if (existing)
      db.prepare(
        "UPDATE connections SET name=?,encrypted_config=? WHERE id=? AND user_id=?",
      ).run(name, encrypted, id, userId);
    else
      db.prepare(
        "INSERT INTO connections (id,user_id,type,name,encrypted_config,created_at) VALUES (?,?,?,?,?,?)",
      ).run(id, userId, type, name, encrypted, new Date().toISOString());
    const approved = userSetting(userId, "homeNetworkSources");
    if (approved?.[id]) setUserSetting(userId, "homeNetworkSources", { ...approved, [id]: approvedAddresses(approved[id], config) });
    return publicConnection(
      db
        .prepare("SELECT * FROM connections WHERE id=? AND user_id=?")
        .get(id, userId),
    );
  }
  function channelUse(profileId, now = Date.now()) {
    return Object.fromEntries(db.prepare("SELECT item_key,plays,seconds,updated_at FROM channel_use WHERE profile_id=?").all(profileId).map((row) => {
      const kept = channelUseKept(row, now);
      return [row.item_key, roundedUse({ plays: row.plays * kept, seconds: row.seconds * kept })];
    }));
  }
  function favorites(profileId) {
    return db
      .prepare(
        "SELECT item FROM favorites WHERE profile_id=? ORDER BY created_at DESC",
      )
      .all(profileId)
      .map((row) => JSON.parse(row.item));
  }
  function visibleConnection(userId, id) {
    const user = db.prepare('SELECT role,disabled,independent FROM users WHERE id=?').get(userId);
    if (!user || user.disabled) throw httpError(403, 'This account is unavailable.');
    if (id === FREE_TV_ID) {
      if (!freeTvEnabled()) throw httpError(404, 'Free TV is turned off on this server.');
      return { ...freeTvConnection(), ownerId: userId };
    }
    if (db.prepare('SELECT id FROM connections WHERE id=? AND user_id=?').get(String(id),userId))
      return { ...getConnection(userId,id), ownerId: userId };
    if (user.role === 'owner' || user.independent) throw httpError(404,'That connection was not found.');
    const row = db.prepare('SELECT c.user_id,g.access FROM connection_grants g JOIN connections c ON c.id=g.connection_id WHERE g.user_id=? AND c.id=?').get(userId,String(id));
    if (!row) throw httpError(403,'This connection is not shared with your account.');
    return { ...getConnection(row.user_id,id), ownerId: row.user_id, shared: true, access: JSON.parse(row.access) };
  }
  function visibleConnections(userId, decrypted=false) {
    const user = db.prepare('SELECT role,independent FROM users WHERE id=?').get(userId);
    const builtIn = [];
    if (freeTvEnabled()) { const { config, ...publicValue } = freeTvConnection(); builtIn.push(decrypted ? freeTvConnection() : publicValue); }
    if (user?.role === 'owner' || user?.independent) return [...listConnections(userId,decrypted), ...builtIn];
    const shared = db.prepare('SELECT connection_id FROM connection_grants WHERE user_id=? ORDER BY rowid').all(userId).map(row => {
      const c=visibleConnection(userId,row.connection_id);
      if (decrypted) return c;
      const {config,ownerId,privateHosts,...publicValue}=c; return publicValue;
    });
    return [...listConnections(userId,decrypted), ...shared, ...builtIn];
  }
  function connectionReader(userId) {
    const known = new Map();
    return (id) => {
      if (!known.has(id)) {
        try { known.set(id, { connection: visibleConnection(userId, id) }); }
        catch (error) { known.set(id, { error }); }
      }
      const { connection, error } = known.get(id);
      if (error) throw error;
      return connection;
    };
  }
  function visibleItem(userId, item, read = (id) => visibleConnection(userId, id)) {
    if (!item.connectionId && item.source?.toLowerCase() === 'open cinema') return false;
    try { if (!item.connectionId) return Boolean(db.prepare("SELECT id FROM users WHERE id=? AND (role='owner' OR independent=1)").get(userId)); const c=read(item.connectionId); return categoryLoaded(c,item) && allows(c.access,item); }
    catch { return false; }
  }
  function queue(profileId) { return db.prepare('SELECT item FROM watch_queue WHERE profile_id=? ORDER BY position,rowid').all(profileId).map(r=>JSON.parse(r.item)); }
  function stars(profileId) { return db.prepare('SELECT metadata FROM profile_stars WHERE profile_id=? ORDER BY rowid').all(profileId).map(r=>JSON.parse(r.metadata)); }
  function profileSetting(profileId, key) { const row = db.prepare('SELECT value FROM profile_settings WHERE profile_id=? AND key=?').get(profileId, key); return row ? JSON.parse(row.value) : undefined; }
  function userSetting(userId, key) { const row = db.prepare('SELECT value FROM user_settings WHERE user_id=? AND key=?').get(userId, key); return row ? JSON.parse(row.value) : undefined; }
  function setUserSetting(userId, key, value) { db.prepare('INSERT INTO user_settings (user_id,key,value) VALUES (?,?,?) ON CONFLICT(user_id,key) DO UPDATE SET value=excluded.value').run(userId, key, JSON.stringify(value)); return value; }
  function setProfileSetting(profileId, key, value) { db.prepare('INSERT INTO profile_settings (profile_id,key,value) VALUES (?,?,?) ON CONFLICT(profile_id,key) DO UPDATE SET value=excluded.value').run(profileId, key, JSON.stringify(value)); return value; }
  const homeNetwork = (userId) => db.prepare("SELECT role FROM users WHERE id=?").get(userId)?.role === "owner" || userSetting(userId, "homeNetwork") === true;
  const approvedAddresses = (approved, config) => connectionAddresses(config).map((address) => address.exact).filter((address) => approved?.includes(address));
  function privateHosts(userId, config, connectionId) {
    const addresses = connectionAddresses(config);
    if (db.prepare("SELECT role FROM users WHERE id=?").get(userId)?.role === "owner") return [...new Set(addresses.map((address) => address.host))];
    if (homeNetwork(userId)) return addresses.map((address) => address.exact);
    return approvedAddresses(userSetting(userId, "homeNetworkSources")?.[connectionId], config);
  }
  // Member sources saved before the home network permission existed keep their exact addresses.
  // A source that cannot be decrypted is recorded as null and read again at the next start.
  function approveExistingSources() {
    const first = !db.prepare("SELECT name FROM schema_migrations WHERE name='member-home-network'").get();
    for (const row of db.prepare("SELECT c.* FROM connections c JOIN users u ON u.id=c.user_id WHERE u.role='member'").all()) {
      const approved = userSetting(row.user_id, "homeNetworkSources") || {};
      if (!first && approved[row.id] !== null) continue;
      let addresses = null;
      try { addresses = connectionAddresses(connectionConfig(row)).map((address) => address.exact); } catch {}
      setUserSetting(row.user_id, "homeNetworkSources", { ...approved, [row.id]: addresses });
    }
    if (first) db.exec("INSERT INTO schema_migrations VALUES ('member-home-network')");
  }
  db.exec("BEGIN IMMEDIATE");
  try { approveExistingSources(); db.exec("COMMIT"); }
  catch (error) { db.exec("ROLLBACK"); db.close(); throw error; }
  return {
    db, homeNetwork, privateHosts,
    visibleConnection, visibleConnections, connectionReader, visibleItem, stars, queue, freeTvEnabled, profileSetting, setProfileSetting, parentalOf, userSetting, setUserSetting,
    profileOwned(userId, id) { return !!db.prepare("SELECT id FROM profiles WHERE id=? AND user_id=?").get(id, userId); },
    renameProfile(userId, id, name, color) { db.prepare("UPDATE profiles SET name=COALESCE(?,name), color=COALESCE(?,color) WHERE id=? AND user_id=?").run(name ?? null, color ?? null, id, userId); },
    secretSetting(name) { const row = db.prepare("SELECT value FROM app_settings WHERE key=?").get(`secret:${name}`); return row ? decryptJSON(row.value, key, `app-setting:${name}`) : undefined; },
    setSecretSetting(name, value) {
      if (value == null) db.prepare("DELETE FROM app_settings WHERE key=?").run(`secret:${name}`);
      else db.prepare("INSERT INTO app_settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(`secret:${name}`, encryptJSON(value, key, `app-setting:${name}`));
    },
    setFreeTvEnabled(enabled) { db.prepare("INSERT INTO app_settings (key,value) VALUES ('freeTv',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(enabled ? 'on' : 'off'); },
    listAccounts() { return db.prepare("SELECT * FROM users ORDER BY created_at,id").all().map(u=>({...publicUser(u), homeNetwork: homeNetwork(u.id), grants: db.prepare("SELECT access FROM connection_grants WHERE user_id=?").all(u.id).map(r=>JSON.parse(r.access))})); },
    createMember({name,email,username,passwordHash,grants,independent=false,playbackDefaults=defaultPlayerPreferences}) {
      const defaults=validatePlayerPreferences(playbackDefaults);
      username = username || email.split("@")[0];
      if (db.prepare("SELECT id FROM users WHERE username=? COLLATE NOCASE").get(username)) throw httpError(409,"An account already uses this username.");
      if (email && db.prepare("SELECT id FROM users WHERE email=?").get(email)) throw httpError(409,"An account already uses this email address.");
      const id=randomUUID(), profileId=randomUUID(), stamp=new Date().toISOString();
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("INSERT INTO users (id,role,name,username,email,password_hash,created_at,independent) VALUES (?,'member',?,?,?,?,?,?)").run(id,name,username,email || null,passwordHash,stamp,Number(independent));
        db.prepare("INSERT INTO profiles (id,user_id,name,color,created_at) VALUES (?,?,?,?,?)").run(profileId,id,name,"#658a73",stamp);
        writePlayerPreferences(profileId,defaults);
        for(const g of grants) db.prepare("INSERT INTO connection_grants VALUES (?,?,?)").run(id,g.connectionId,JSON.stringify(g));
        db.exec("COMMIT");
      } catch(e) { db.exec("ROLLBACK"); throw e; }
      return publicUser(db.prepare("SELECT * FROM users WHERE id=?").get(id));
    },
    updateMember(id,{name,disabled,grants,passwordHash,homeNetwork}) {
      const user=db.prepare("SELECT * FROM users WHERE id=? AND role='member'").get(id);
      if (!user) throw httpError(404,"That member account was not found.");
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("UPDATE users SET name=?,disabled=?,password_hash=? WHERE id=?").run(name??user.name,disabled===undefined?user.disabled:Number(disabled),passwordHash??user.password_hash,id);
        if (grants) { db.prepare("DELETE FROM connection_grants WHERE user_id=?").run(id); for(const g of grants) db.prepare("INSERT INTO connection_grants VALUES (?,?,?)").run(id,g.connectionId,JSON.stringify(g)); }
        if (homeNetwork !== undefined) setUserSetting(id, "homeNetwork", homeNetwork);
        if (passwordHash || disabled) db.prepare("DELETE FROM sessions WHERE user_id=?").run(id);
        db.exec("COMMIT");
      } catch(e) {db.exec("ROLLBACK");throw e;}
    },
    deleteMember(id) { if(!db.prepare("SELECT id FROM users WHERE id=? AND role='member'").get(id)) throw httpError(404,"That member account was not found."); db.prepare("DELETE FROM users WHERE id=?").run(id); },
    toggleStar(profileId,value) {
      const params=[profileId,value.connectionId,value.kind,value.id];
      if(db.prepare("SELECT item_id FROM profile_stars WHERE profile_id=? AND connection_id=? AND kind=? AND item_id=?").get(...params)) db.prepare("DELETE FROM profile_stars WHERE profile_id=? AND connection_id=? AND kind=? AND item_id=?").run(...params);
      else { if(stars(profileId).length>=500) throw httpError(400,"You can star up to 500 channels and categories."); db.prepare("INSERT INTO profile_stars VALUES (?,?,?,?,?)").run(...params,JSON.stringify(value)); }
      return stars(profileId);
    },
    updateQueue(profileId,action,item) {
      const key=item?itemKey(item):"";
      if(action==="clear") db.prepare("DELETE FROM watch_queue WHERE profile_id=?").run(profileId);
      else if(action==="remove") db.prepare("DELETE FROM watch_queue WHERE profile_id=? AND item_key=?").run(profileId,key);
      else if(action==="add") { if(queue(profileId).length>=100) throw httpError(400,"Your playlist can hold up to 100 videos."); db.prepare("INSERT OR IGNORE INTO watch_queue VALUES (?,?,?,COALESCE((SELECT MAX(position)+1 FROM watch_queue WHERE profile_id=?),0))").run(profileId,key,JSON.stringify(item),profileId); }
      else throw httpError(400,"Choose a playlist action.");
      return queue(profileId);
    },
    ...browsers,
    setupRequired,
    createOwner,
    createSession,
    getSession,
    renewSession,
    profiles,
    getConnection,
    listConnections,
    saveConnection,
    close() {
      db.close();
    },
    readProviderCatalog(connectionId, resource, fingerprint) {
      const row = db.prepare('SELECT fingerprint,encrypted_value FROM provider_catalog_cache WHERE connection_id=? AND resource=?').get(connectionId, resource);
      if (!row || row.fingerprint !== fingerprint) return undefined;
      try { return decryptJSON(row.encrypted_value, key, `provider-catalog:v1:${connectionId}:${resource}`); }
      catch { return undefined; }
    },
    writeProviderCatalog(connectionId, resource, fingerprint, value) {
      const encrypted = encryptJSON(value, key, `provider-catalog:v1:${connectionId}:${resource}`);
      db.prepare('INSERT INTO provider_catalog_cache(connection_id,resource,fingerprint,encrypted_value,stored_at) VALUES(?,?,?,?,?) ON CONFLICT(connection_id,resource) DO UPDATE SET fingerprint=excluded.fingerprint,encrypted_value=excluded.encrypted_value,stored_at=excluded.stored_at').run(connectionId, resource, fingerprint, encrypted, Date.now());
      db.prepare("DELETE FROM provider_catalog_cache WHERE connection_id=? AND resource IN (SELECT resource FROM provider_catalog_cache WHERE connection_id=? AND resource LIKE 'series:%' ORDER BY stored_at DESC LIMIT -1 OFFSET 128)").run(connectionId,connectionId);
    },
    sealMedia(value) {
      const sealed = Buffer.from(
        encryptJSON(value, key, "media-resource:v1", repeatableNonce(value, key, "media-resource:v1")),
        "base64",
      ).toString("base64url");
      if (sealed.length > 20_000)
        throw httpError(400, "The media reference is too large.");
      return sealed;
    },
    openMedia(token) {
      if (
        typeof token !== "string" ||
        token.length > 20_000 ||
        !/^[A-Za-z0-9_-]+$/.test(token)
      )
        throw httpError(404, "That media reference was not found.");
      try {
        return decryptJSON(
          Buffer.from(token, "base64url").toString("base64"),
          key,
          "media-resource:v1",
        );
      } catch {
        throw httpError(404, "That media reference was not found.");
      }
    },
    findUser(email) {
      return db.prepare("SELECT * FROM users WHERE username=? COLLATE NOCASE OR email=? COLLATE NOCASE").get(email,email);
    },
    findUserById(id) {
      return publicUser(db.prepare("SELECT * FROM users WHERE id=?").get(id));
    },
    preferences(userId) {
      const row = db
        .prepare(
          "SELECT auto_play_next,hide_youtube_shorts,plex_direct_play FROM user_preferences WHERE user_id=?",
        )
        .get(userId);
      return {
        autoPlayNext: row ? Boolean(row.auto_play_next) : true,
        ...(row?.hide_youtube_shorts != null
          ? { hideYouTubeShorts: Boolean(row.hide_youtube_shorts) }
          : {}),
        ...(row?.plex_direct_play != null
          ? { plexDirectPlay: Boolean(row.plex_direct_play) }
          : {}),
      };
    },
    savePreferences(userId, value, { initializeYouTubeShorts = false } = {}) {
      const fields =
        value && typeof value === "object" && !Array.isArray(value)
          ? Object.keys(value)
          : [];
      if (
        !fields.length ||
        fields.some(
          (field) =>
            !["autoPlayNext", "hideYouTubeShorts", "plexDirectPlay"].includes(field) ||
            typeof value[field] !== "boolean",
        ) ||
        typeof initializeYouTubeShorts !== "boolean" ||
        (initializeYouTubeShorts &&
          (fields.length !== 1 || fields[0] !== "hideYouTubeShorts"))
      )
        throw httpError(400, "Choose valid account preferences.");
      if (initializeYouTubeShorts) {
        db.prepare(
          "INSERT INTO user_preferences (user_id,auto_play_next,hide_youtube_shorts) VALUES (?,1,?) ON CONFLICT(user_id) DO UPDATE SET hide_youtube_shorts=excluded.hide_youtube_shorts WHERE user_preferences.hide_youtube_shorts IS NULL",
        ).run(userId, Number(value.hideYouTubeShorts));
      } else {
        const autoPlayNext = Object.hasOwn(value, "autoPlayNext")
          ? Number(value.autoPlayNext)
          : null;
        const hideYouTubeShorts = Object.hasOwn(value, "hideYouTubeShorts")
          ? Number(value.hideYouTubeShorts)
          : null;
        const plexDirectPlay = Object.hasOwn(value, "plexDirectPlay")
          ? Number(value.plexDirectPlay)
          : null;
        db.prepare(
          "INSERT INTO user_preferences (user_id,auto_play_next,hide_youtube_shorts,plex_direct_play) VALUES (?,COALESCE(?,1),?,?) ON CONFLICT(user_id) DO UPDATE SET auto_play_next=COALESCE(?,user_preferences.auto_play_next),hide_youtube_shorts=COALESCE(excluded.hide_youtube_shorts,user_preferences.hide_youtube_shorts),plex_direct_play=COALESCE(excluded.plex_direct_play,user_preferences.plex_direct_play)",
        ).run(userId, autoPlayNext, hideYouTubeShorts, plexDirectPlay, autoPlayNext);
      }
      return this.preferences(userId);
    },
    playerPreferences(userId, profileId) {
      if (!db.prepare("SELECT id FROM profiles WHERE id=? AND user_id=?").get(profileId,userId)) throw httpError(404,"That profile was not found.");
      const row=db.prepare("SELECT * FROM profile_player_preferences WHERE profile_id=?").get(profileId);
      return { subtitleLanguage:row?.subtitle_language || null, subtitlesEnabled:Boolean(row?.subtitles_enabled), audioLanguage:row?.audio_language || null, qualityId:row?.quality_id || 'auto' };
    },
    savePlayerPreferences(userId, profileId, value) {
      const saved=validatePlayerPreferences(value,this.playerPreferences(userId,profileId));
      writePlayerPreferences(profileId,saved);
      return this.playerPreferences(userId,profileId);
    },
    deleteSession(id) {
      db.prepare("DELETE FROM sessions WHERE parent_session_id=?").run(id);
      db.prepare("DELETE FROM sessions WHERE id=?").run(id);
    },
    googleLinks() {
      return db.prepare("SELECT user_id AS accountId,email,linked_at AS linkedAt FROM google_links ORDER BY linked_at,user_id").all().map((row) => ({ ...row }));
    },
    setGoogleLink(userId, email) {
      if (!db.prepare("SELECT id FROM users WHERE id=?").get(userId)) throw httpError(404, "That account was not found.");
      const other = db.prepare("SELECT user_id FROM google_links WHERE email=?").get(email);
      if (other && other.user_id !== userId) throw httpError(409, "This Google account is already linked to another TesPlay account.");
      db.prepare("INSERT INTO google_links (user_id,email,linked_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET email=excluded.email,linked_at=excluded.linked_at").run(userId, email, new Date().toISOString());
    },
    removeGoogleLink(userId) {
      if (!db.prepare("DELETE FROM google_links WHERE user_id=?").run(userId).changes) throw httpError(404, "This account has no linked Google account.");
    },
    userForGoogleEmail(email) {
      return publicUser(db.prepare("SELECT u.* FROM google_links g JOIN users u ON u.id=g.user_id WHERE g.email=?").get(email));
    },
    passwordHashFor(userId) {
      return db.prepare("SELECT password_hash FROM users WHERE id=?").get(userId)?.password_hash ?? null;
    },
    changePassword(userId, passwordHash, keepSessionId) {
      const others = db.prepare("SELECT id FROM sessions WHERE user_id=? AND id<>? AND (parent_session_id IS NULL OR parent_session_id<>?)")
        .all(userId, keepSessionId, keepSessionId).map((row) => row.id);
      db.prepare("UPDATE users SET password_hash=? WHERE id=?").run(passwordHash, userId);
      for (const id of others) this.deleteSession(id);
      return others;
    },
    createProfile(userId, name, color) {
      if (profiles(userId).length >= 8)
        throw httpError(400, "You can create up to eight profiles.");
      const id = randomUUID();
      db.prepare(
        "INSERT INTO profiles (id,user_id,name,color,created_at) VALUES (?,?,?,?,?)",
      ).run(id, userId, name, color, new Date().toISOString());
      return id;
    },
    selectProfile(userId, sessionId, id) {
      if (
        !db
          .prepare("SELECT id FROM profiles WHERE id=? AND user_id=?")
          .get(id, userId)
      )
        throw httpError(404, "That profile was not found.");
      db.prepare(
        "UPDATE sessions SET profile_id=?,remote_room_id=NULL,device_mode='browser' WHERE id=? AND user_id=?",
      ).run(id, sessionId, userId);
    },
    deleteProfile(userId, id) {
      if (
        !db
          .prepare("SELECT id FROM profiles WHERE id=? AND user_id=?")
          .get(id, userId)
      )
        throw httpError(404, "That profile was not found.");
      if (profiles(userId).length <= 1)
        throw httpError(400, "Keep at least one profile.");
      db.prepare("DELETE FROM profiles WHERE id=? AND user_id=?").run(
        id,
        userId,
      );
    },
    deleteConnection(userId, id) {
      getConnection(userId, id);
      db.prepare("DELETE FROM connections WHERE id=? AND user_id=?").run(
        id,
        userId,
      );
      iptvConfigs.delete(id);
      for (const table of ["favorites", "progress"])
        db.prepare(
          `DELETE FROM ${table} WHERE profile_id IN (SELECT id FROM profiles WHERE user_id=?) AND json_extract(item,'$.connectionId')=?`,
        ).run(userId, id);
    },
    recordChannelUse(profileId, item, { plays = 0, seconds = 0 }, now = Date.now()) {
      const key = itemKey(item);
      const row = db.prepare("SELECT plays,seconds,updated_at FROM channel_use WHERE profile_id=? AND item_key=?").get(profileId, key);
      const kept = row ? channelUseKept(row, now) : 0;
      const totals = { plays: (row?.plays || 0) * kept + plays, seconds: (row?.seconds || 0) * kept + seconds };
      db.prepare("INSERT INTO channel_use (profile_id,item_key,plays,seconds,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(profile_id,item_key) DO UPDATE SET plays=excluded.plays,seconds=excluded.seconds,updated_at=excluded.updated_at")
        .run(profileId, key, totals.plays, totals.seconds, now);
      db.prepare("DELETE FROM channel_use WHERE profile_id=? AND item_key NOT IN (SELECT item_key FROM channel_use WHERE profile_id=? ORDER BY updated_at DESC LIMIT 500)").run(profileId, profileId);
      return roundedUse(totals);
    },
    libraryState(profileId) {
      return {
        favorites: favorites(profileId),
        channelUse: channelUse(profileId),
        progress: db
          .prepare(
            "SELECT item,seconds,duration,updated_at FROM progress WHERE profile_id=? ORDER BY updated_at DESC LIMIT 500",
          )
          .all(profileId)
          .map((row) => ({
            item: JSON.parse(row.item),
            seconds: row.seconds,
            duration: row.duration,
            updatedAt: row.updated_at,
          })),
      };
    },
    toggleFavorite(profileId, item) {
      const key = itemKey(item);
      if (
        db
          .prepare(
            "SELECT item_key FROM favorites WHERE profile_id=? AND item_key=?",
          )
          .get(profileId, key)
      )
        db.prepare(
          "DELETE FROM favorites WHERE profile_id=? AND item_key=?",
        ).run(profileId, key);
      else {
        if (
          db
            .prepare(
              "SELECT COUNT(*) AS count FROM favorites WHERE profile_id=?",
            )
            .get(profileId).count >= 500
        )
          throw httpError(400, "Your list can contain up to 500 titles.");
        db.prepare(
          "INSERT INTO favorites (profile_id,item_key,item,created_at) VALUES (?,?,?,?)",
        ).run(profileId, key, JSON.stringify(item), new Date().toISOString());
      }
      return favorites(profileId);
    },
    saveProgress(profileId, item, seconds, duration) {
      db.prepare(
        "INSERT INTO progress (profile_id,item_key,item,seconds,duration,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(profile_id,item_key) DO UPDATE SET item=excluded.item,seconds=excluded.seconds,duration=excluded.duration,updated_at=excluded.updated_at",
      ).run(
        profileId,
        itemKey(item),
        JSON.stringify(item),
        seconds,
        duration,
        new Date().toISOString(),
      );
      db.prepare(
        "DELETE FROM progress WHERE profile_id=? AND item_key NOT IN (SELECT item_key FROM progress WHERE profile_id=? ORDER BY updated_at DESC LIMIT 500)",
      ).run(profileId, profileId);
    },
  };
}
