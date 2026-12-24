import { httpError } from './security.js';
import {
  classifyScreen, defaultScreenSettings, defaultServerPolicy, pickRoute,
  validateScreenSettings, validateServerPolicy,
} from './processing-policy.js';

function installTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS server_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS screen_processing (session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, settings TEXT NOT NULL, updated_at INTEGER NOT NULL);`);
}

const parse = (text, fallback) => { try { return { ...fallback, ...JSON.parse(text) }; } catch { return { ...fallback }; } };

export function createProcessing({ db, media, transcoder }) {
  installTables(db);
  const policy = () => parse(db.prepare("SELECT value FROM server_settings WHERE key='processing'").get()?.value, defaultServerPolicy);
  const savePolicy = (value) => {
    const next = validateServerPolicy(value, policy());
    db.prepare("INSERT INTO server_settings (key,value) VALUES ('processing',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(next));
    return next;
  };
  const screenSettings = (req) => parse(db.prepare('SELECT settings FROM screen_processing WHERE session_id=?').get(req.session.id)?.settings, { ...defaultScreenSettings, capabilities: null });
  const saveScreen = (req, value) => {
    const next = validateScreenSettings(value, screenSettings(req));
    db.prepare('INSERT INTO screen_processing (session_id,settings,updated_at) VALUES (?,?,?) ON CONFLICT(session_id) DO UPDATE SET settings=excluded.settings,updated_at=excluded.updated_at')
      .run(req.session.id, JSON.stringify(next), Date.now());
    return next;
  };
  const publicScreen = (req) => {
    const settings = screenSettings(req);
    const detected = classifyScreen({ userAgent: req.headers['user-agent'], screenProfile: 'auto', capabilities: settings.capabilities });
    const effective = classifyScreen({ userAgent: req.headers['user-agent'], screenProfile: settings.screenProfile, capabilities: settings.capabilities });
    return { ...settings, detectedProfile: detected.profile, effectiveProfile: effective.profile, profileReason: effective.reason };
  };

  async function playback(req, connection, { resource, type, streamKind, cacheKey, live = false }) {
    const direct = (reason, extra = {}) => ({ url: media.register(req, connection, resource), type, ...(streamKind ? { streamKind } : {}), route: 'browser', reason, ...extra });
    const settings = screenSettings(req);
    const requested = ['browser', 'server'].includes(req.query?.route) ? req.query.route : settings.route;
    const current = policy();
    const screen = { route: requested, capabilities: settings.capabilities,
      profile: classifyScreen({ userAgent: req.headers['user-agent'], screenProfile: settings.screenProfile, capabilities: settings.capabilities }).profile };
    if (!resource.url || resource.getHeaders || resource.hlsText || resource.root)
      return direct('The browser plays this source directly.');
    let probe = null;
    if (current.serverProcessing !== 'passthrough' && requested !== 'browser')
      probe = await transcoder.probe(cacheKey, { url: resource.url, headers: resource.headers, allowedPrivateHosts: resource.allowedPrivateHosts }, { hls: type === 'hls', live }).catch(() => null);
    const pick = pickRoute({ probe, provider: connection?.type || '', screen, policy: current });
    if (pick.route !== 'server') return direct(pick.reason, pick.unsupported ? { unsupported: true } : {});
    if (pick.ffmpegPlan.mode === 'convert' && !transcoder.canConvert(current.maxConversions))
      throw Object.assign(httpError(503, 'The server is already converting as many videos as allowed. Try again later.'), { code: 'busy' });
    const start = Number(req.query?.start);
    const startSeconds = probe.live || !(start > 0) ? 0 : Math.min(start, Math.max(0, (probe.duration || 0) - 1));
    const url = media.register(req, connection, { ...resource, kind: 'hls', transcode: {
      plan: { ...pick.ffmpegPlan, container: probe.container }, startSeconds, durationSeconds: probe.duration,
      maxConversions: current.maxConversions, hardwareAcceleration: current.hardwareAcceleration,
    } });
    return { url, type: 'hls', isLive: probe.live, route: 'server', reason: pick.reason,
      processing: { mode: pick.ffmpegPlan.mode, startSeconds, durationSeconds: probe.duration } };
  }

  function registerRoutes(app, { requireOwner }) {
    app.get('/api/processing/policy', requireOwner, async (req, res, next) => {
      try {
        const { available, hardware } = await transcoder.tools();
        res.json({ ...policy(), ffmpegAvailable: available, hardwareEncoder: hardware, ...transcoder.status() });
      } catch (error) { next(error); }
    });
    app.patch('/api/processing/policy', requireOwner, (req, res) => res.json(savePolicy(req.body)));
    app.get('/api/processing/screen', (req, res) => res.json(publicScreen(req)));
    app.patch('/api/processing/screen', (req, res) => { saveScreen(req, req.body); res.json(publicScreen(req)); });
  }

  return { playback, registerRoutes, policy };
}
