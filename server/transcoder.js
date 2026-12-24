import http from 'node:http';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, stat, rm } from 'node:fs/promises';
import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { requestRemote, rewriteHls, rewriteLimitedHls, validateRemoteUrl } from './media.js';
import { ffmpegOutputArgs, summarizeProbe } from './processing-policy.js';
import { httpError } from './security.js';

const execute = promisify(execFile);
const PROTOCOLS = 'http,tcp,crypto';
const FORMATS = 'hls,mpegts,mov,mp4,matroska,webm,aac,mp3,ac3,eac3,dts,flv,avi,mpeg,ogg,wav,flac,mp2';
const AHEAD_SEGMENTS = 10;
const RELAY_ENTRIES = 20000;
const FILE_NAME = /^(?:init\.mp4|seg_(\d{1,9})\.m4s)$/;

export function exposePlaylist(text, { live, fetchedMax, minimum = 2, ahead = 3, complete = true }) {
  if (live) return text;
  let sequence = Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(text)?.[1] || 0);
  const head = [], blocks = [];
  let block = [], ended = false;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (line.trim() === '#EXT-X-ENDLIST') { ended = true; continue; }
    if (!blocks.length && !block.length && !/^#EXTINF|^#EXT-X-DISCONTINUITY|^#EXT-X-PROGRAM-DATE-TIME/.test(line)) { head.push(line); continue; }
    block.push(line);
    if (!line.startsWith('#')) { blocks.push({ sequence: sequence++, lines: block }); block = []; }
  }
  const limit = fetchedMax < 0 ? (blocks[0]?.sequence ?? 0) + minimum - 1 : fetchedMax + ahead;
  const shown = blocks.filter((b) => b.sequence <= limit);
  return [...head, ...shown.flatMap((b) => b.lines), ...(ended && complete && shown.length === blocks.length ? ['#EXT-X-ENDLIST'] : [])].join('\n') + '\n';
}

function createRelay() {
  const sessions = new Map();
  let port = 0, starting;
  const server = http.createServer(async (req, res) => {
    const match = /^\/([A-Za-z0-9_-]{32})\/(\d{1,7})(?:\.[a-z0-9]{1,5})?$/.exec(req.url || '');
    const session = match && sessions.get(match[1]);
    const resource = session?.resources.get(match[2]);
    if (!resource || !['GET', 'HEAD'].includes(req.method)) { res.statusCode = 404; return res.end(); }
    session.resources.delete(match[2]);
    session.resources.set(match[2], resource);
    const controller = new AbortController();
    session.controllers.add(controller);
    res.once('close', () => { controller.abort(); session.controllers.delete(controller); });
    try {
      const upstream = await requestRemote(resource.url, {
        headers: { ...resource.headers, ...(req.headers.range ? { Range: req.headers.range } : {}) },
        allowedPrivateHosts: resource.allowedPrivateHosts, timeout: 30000, signal: controller.signal,
      });
      if (upstream.statusCode < 200 || upstream.statusCode >= 300) { upstream.resume(); res.statusCode = 502; return res.end(); }
      const type = String(upstream.headers['content-type'] || 'application/octet-stream');
      const iterator = upstream[Symbol.asyncIterator]();
      let head = Buffer.alloc(0), done = false;
      while (head.length < 64 && !done) { const r = await iterator.next(); if (r.done) done = true; else head = Buffer.concat([head, r.value]); }
      if (/mpegurl/i.test(type) || /\.m3u8?(?:\?|$)/i.test(upstream.finalUrl) || /^(?:\uFEFF)?\s*#EXTM3U/.test(head.toString('utf8'))) {
        const parts = [head];
        for (let size = head.length; !done;) {
          const r = await iterator.next();
          if (r.done) break;
          if ((size += r.value.length) > 2 * 1024 * 1024) throw new Error('playlist too large');
          parts.push(r.value);
        }
        const text = Buffer.concat(parts).toString('utf8');
        if (!text.replace(/^\uFEFF/, '').trimStart().startsWith('#EXTM3U')) { res.statusCode = 502; return res.end(); }
        const origin = new URL(upstream.finalUrl).origin;
        if (upstream.finalUrl !== resource.url) {
          if (origin !== new URL(resource.url).origin) resource.headers = {};
          resource.url = upstream.finalUrl;
        }
        const rewritten = rewriteLimitedHls(text, upstream.finalUrl, (url) =>
          session.add(url, new URL(url).origin === origin ? resource.headers : {}, resource.allowedPrivateHosts), RELAY_ENTRIES);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        return res.end(rewritten);
      }
      res.statusCode = upstream.statusCode;
      for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges'])
        if (upstream.headers[name]) res.setHeader(name, upstream.headers[name]);
      if (req.method === 'HEAD') { upstream.destroy(); return res.end(); }
      await pipeline(async function* () {
        if (head.length) { await session.gate(controller.signal); yield head; }
        while (!done) {
          const r = await iterator.next();
          if (r.done) return;
          await session.gate(controller.signal);
          yield r.value;
        }
      }, res);
    } catch { res.destroy(); }
  });
  server.keepAliveTimeout = 5000;
  return {
    async open({ url, headers = {}, allowedPrivateHosts = [] }, gate = async () => {}) {
      starting ??= new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', () => resolve(port = server.address().port)));
      await starting;
      const secret = randomBytes(24).toString('base64url');
      let next = 1;
      const session = {
        resources: new Map(), urls: new Map(), controllers: new Set(), gate,
        add(target, childHeaders, hosts) {
          let id = session.urls.get(target);
          if (!id) {
            try { validateRemoteUrl(target); } catch { return `http://127.0.0.1:${port}/${secret}/0`; }
            id = String(next++);
            session.urls.set(target, id);
            session.resources.set(id, { target, url: target, headers: childHeaders, allowedPrivateHosts: hosts });
            if (session.resources.size > RELAY_ENTRIES) { const [oldId, old] = session.resources.entries().next().value; session.resources.delete(oldId); session.urls.delete(old.target); }
          }
          const extension = path.extname(new URL(target).pathname).toLowerCase();
          return `http://127.0.0.1:${port}/${secret}/${id}${/^\.[a-z0-9]{1,5}$/.test(extension) ? extension : ''}`;
        },
        close() { sessions.delete(secret); for (const c of session.controllers) c.abort(); },
      };
      sessions.set(secret, session);
      session.entry = session.add(url, headers, allowedPrivateHosts);
      return session;
    },
    close() { for (const s of sessions.values()) s.close(); server.close(); server.closeAllConnections?.(); },
  };
}

export function createTranscoder({
  ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg',
  ffprobe = process.env.FFPROBE_PATH || 'ffprobe',
  scratchDir = process.env.TRANSCODE_DIR || path.join(tmpdir(), 'tesplay-transcode'),
  scratchBytes = Number(process.env.TRANSCODE_SCRATCH_BYTES) || 1024 ** 3,
  probeTimeoutMs = 5000,
  readyTimeoutMs = 30000,
  devices = { dri: '/dev/dri/renderD128', nvidia: '/dev/nvidia0' },
} = {}) {
  const relay = createRelay();
  const jobs = new Map();
  const probes = new Map();
  let tooling;

  function tools() {
    tooling ??= (async () => {
      const [version, encoders, hls, filters] = await Promise.all([
        execute(ffmpeg, ['-hide_banner', '-version'], { timeout: 5000 }).then((r) => r.stdout, () => ''),
        execute(ffmpeg, ['-hide_banner', '-encoders'], { timeout: 5000 }).then((r) => r.stdout, () => ''),
        execute(ffmpeg, ['-hide_banner', '-h', 'demuxer=hls'], { timeout: 5000 }).then((r) => r.stdout, () => ''),
        execute(ffmpeg, ['-hide_banner', '-filters'], { timeout: 5000 }).then((r) => r.stdout, () => ''),
      ]);
      const has = (name) => new RegExp(`\\b${name}\\b`).test(encoders);
      const hardware = existsSync(devices.nvidia) && has('h264_nvenc') ? 'h264_nvenc'
        : existsSync(devices.dri) && has('h264_vaapi') ? 'h264_vaapi'
        : existsSync(devices.dri) && has('h264_qsv') ? 'h264_qsv' : null;
      return { available: Boolean(version), lenientHls: hls.includes('extension_picky') ? ['-extension_picky', '0'] : [], hardware, tonemap: /\bzscale\b/.test(filters) && /\btonemap\b/.test(filters) };
    })();
    return tooling;
  }

  function probe(key, source, { hls = false, live = false } = {}) {
    const now = Date.now();
    const cached = probes.get(key);
    if (cached && cached.expires > now) return cached.value;
    const value = (async () => {
      const { lenientHls } = await tools();
      const session = await relay.open(source);
      try {
        const { stdout } = await execute(ffprobe, [
          '-v', 'error', '-protocol_whitelist', PROTOCOLS, '-format_whitelist', FORMATS,
          ...(hls ? lenientHls : []),
          '-probesize', '1500000', '-analyzeduration', '1500000',
          '-show_entries', 'format=format_name,duration:stream=codec_type,codec_name,profile,pix_fmt,color_transfer,bits_per_raw_sample,height,avg_frame_rate,r_frame_rate,channels:stream_disposition=attached_pic',
          '-of', 'json', session.entry,
        ], { timeout: probeTimeoutMs, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 });
        return summarizeProbe(JSON.parse(stdout), { live });
      } finally { session.close(); }
    })();
    probes.set(key, { value, expires: now + 6 * 3600000 });
    value.catch(() => probes.set(key, { value, expires: Date.now() + 5 * 60000 }));
    if (probes.size > 500) probes.delete(probes.keys().next().value);
    return value;
  }

  const activeConversions = () => [...jobs.values()].filter((j) => j.plan.mode === 'convert' && !j.exited).length;
  const dirBytes = async (dir) => (await Promise.all((await readdir(dir).catch(() => [])).map((n) => stat(path.join(dir, n)).then((s) => s.size, () => 0)))).reduce((a, b) => a + b, 0);

  function release(token) {
    const job = jobs.get(token);
    if (!job) return;
    jobs.delete(token);
    clearInterval(job.timer);
    job.closed = true;
    job.proc?.kill('SIGKILL');
    job.relay?.close();
    for (const wake of job.waiters) wake();
    rm(job.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
  }

  async function start(token, item) {
    const { plan, startSeconds = 0, durationSeconds = null, maxConversions = 1, hardwareAcceleration = 'auto' } = item.transcode;
    const { available, lenientHls, hardware, tonemap } = await tools();
    if (!available) throw httpError(503, 'Server processing needs FFmpeg on the server.');
    if (plan.mode === 'convert' && activeConversions() >= maxConversions)
      throw Object.assign(httpError(503, 'The server is already converting as many videos as allowed. Try again later.'), { code: 'busy' });
    let used = 0;
    for (const other of jobs.values()) used += other.bytes;
    if (used > scratchBytes * 0.75)
      throw Object.assign(httpError(503, 'Temporary server storage is busy with other streams. Try again later.'), { code: 'busy' });
    await mkdir(scratchDir, { recursive: true, mode: 0o700 });
    const job = { token, plan, live: plan.live, dir: await mkdtemp(path.join(scratchDir, 'job-')), fetchedMax: -1, last: -1,
      text: '', bytes: 0, waiters: new Set(), lastAccess: Date.now(), exited: null, closed: false, ticks: 0,
      startSeconds, durationSeconds, produced: 0, counted: -1, truncated: false };
    jobs.set(token, job);
    const throttled = () => !job.live && job.last - job.fetchedMax > AHEAD_SEGMENTS && !job.closed;
    job.relay = await relay.open(item, async (signal) => {
      while (throttled() && !signal.aborted) await new Promise((resolve) => job.waiters.add(resolve));
    });
    const encoder = plan.mode === 'convert' && hardwareAcceleration === 'auto' && hardware ? hardware : 'libx264';
    const args = ['-nostdin', '-hide_banner', '-loglevel', 'error',
      '-protocol_whitelist', PROTOCOLS, '-format_whitelist', FORMATS,
      ...(plan.container === 'hls' ? lenientHls : []),
      ...(encoder === 'h264_vaapi' ? ['-vaapi_device', devices.dri] : []),
      ...(job.live ? [] : ['-reconnect', '1', '-reconnect_on_network_error', '1']),
      ...(startSeconds > 0 && !job.live ? ['-ss', String(startSeconds)] : []),
      '-i', job.relay.entry, ...ffmpegOutputArgs(plan, { encoder, tonemap, segmentSeconds: job.live ? 2 : 4, listSize: job.live ? 10 : 30 })];
    job.proc = spawn(ffmpeg, args, { cwd: job.dir, stdio: ['ignore', 'ignore', 'pipe'] });
    job.proc.stderr.on('data', () => {});
    job.proc.once('error', () => { job.exited = { code: -1 }; });
    job.proc.once('exit', (code) => { job.exited = { code }; void poll(job); });
    job.timer = setInterval(() => void poll(job), 500);
    job.timer.unref?.();
    return job;
  }

  async function poll(job) {
    if (job.closed) return;
    const text = await readFile(path.join(job.dir, 'index.m3u8'), 'utf8').catch(() => '');
    if (text.startsWith('#EXTM3U')) {
      job.text = text;
      const first = Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(text)?.[1] || 0);
      let sequence = first;
      for (const [, seconds] of text.matchAll(/^#EXTINF:([\d.]+)/gm)) {
        if (sequence > job.counted) { job.produced += Number(seconds) || 0; job.counted = sequence; }
        sequence++;
      }
      job.last = sequence - 1;
    }
    if (job.exited && !job.live && job.durationSeconds && job.startSeconds + job.produced < job.durationSeconds - 10) job.truncated = true;
    for (const wake of job.waiters) wake();
    job.waiters.clear();
    if (++job.ticks % 10 === 0) {
      job.bytes = await dirBytes(job.dir);
      if (job.bytes > scratchBytes / 2) { job.failed = 'This stream used too much temporary server storage.'; job.proc?.kill('SIGKILL'); }
    }
    if (Date.now() - job.lastAccess > (job.live ? 60000 : 10 * 60000)) release(job.token);
  }

  async function ready(job, signal) {
    const deadline = Date.now() + readyTimeoutMs;
    const enough = () => job.last >= (job.live ? 0 : 1) || /#EXT-X-ENDLIST/.test(job.text);
    while (!enough()) {
      if (job.failed) throw httpError(502, job.failed);
      if (job.exited) throw httpError(502, 'The server could not process this stream.');
      if (job.closed) throw httpError(410, 'This stream ended. Open the title again.');
      if (Date.now() > deadline) throw httpError(504, 'The server could not start this stream in time.');
      signal.throwIfAborted();
      await new Promise((resolve) => job.waiters.add(resolve));
    }
  }

  return {
    probe,
    tools,
    canConvert: (maxConversions) => activeConversions() < maxConversions,
    status: () => ({ jobs: jobs.size, conversions: activeConversions() }),
    touch(token) { const job = jobs.get(token); if (job) job.lastAccess = Date.now(); return Boolean(job); },
    release,
    async handle(req, res, item, token, signal, registerChild) {
      if (item.transcode) {
        item.transcodeJob ??= start(token, item).catch((error) => { item.transcodeJob = undefined; throw error; });
        const job = await item.transcodeJob;
        if (job.closed) throw httpError(410, 'This stream ended. Open the title again.');
        job.lastAccess = Date.now();
        await ready(job, signal);
        if (job.truncated && job.fetchedMax >= job.last)
          throw httpError(502, 'The source stopped before the end of this title. Open it again to continue.');
        item.children ??= new Map();
        const text = exposePlaylist(job.text, { live: job.live, fetchedMax: job.fetchedMax, complete: !job.truncated });
        const rewritten = rewriteHls(text, 'https://transcode.invalid/', (url) => {
          const name = new URL(url).pathname.slice(1);
          if (!item.children.has(name)) item.children.set(name, registerChild(name));
          if (item.children.size > 20000) item.children.delete(item.children.keys().next().value);
          return item.children.get(name);
        });
        return res.type('application/vnd.apple.mpegurl').send(rewritten);
      }
      const job = jobs.get(item.transcodeToken);
      const match = FILE_NAME.exec(item.transcodeFile);
      if (!job || !match) throw httpError(404, 'This stream ended. Open the title again.');
      job.lastAccess = Date.now();
      if (match[1] !== undefined && Number(match[1]) > job.fetchedMax) {
        job.fetchedMax = Number(match[1]);
        for (const wake of job.waiters) wake();
        job.waiters.clear();
      }
      res.setHeader('Content-Type', 'video/mp4');
      await new Promise((resolve, reject) => res.sendFile(item.transcodeFile, { root: job.dir, cacheControl: false, dotfiles: 'deny' },
        (error) => error && !res.headersSent ? reject(httpError(404, 'This part of the stream is no longer available.')) : resolve()));
    },
    close() {
      for (const token of [...jobs.keys()]) release(token);
      relay.close();
    },
    killAll() {
      for (const job of jobs.values()) { job.proc?.kill('SIGKILL'); try { rmSync(job.dir, { recursive: true, force: true }); } catch {} }
    },
  };
}
