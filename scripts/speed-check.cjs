const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const flag = (name, fallback) => process.argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1] || fallback;
const dirs = process.argv.slice(2).filter(a => !a.startsWith('--')).map(d => path.resolve(d));
if (!dirs.length) dirs.push(path.resolve(__dirname, '..'));
const RUNS = Number(flag('runs', 5)), PORT = Number(flag('port', 4192)), OUT = flag('out', ''), SHOTS = flag('shots', ''), ONLY = flag('profile', '');
const HOST = process.env.SPEED_LAN_IP || Object.values(os.networkInterfaces()).flat().find(a => a.family === 'IPv4' && !a.internal && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(a.address))?.address;
if (!HOST) throw new Error('The fake provider needs a LAN address (set SPEED_LAN_IP).');
const FAST_4G = { offline: false, latency: 165, downloadThroughput: 1012500, uploadThroughput: 168750 };
const TESLA_UA = 'Mozilla/5.0 (X11; GNU/Linux) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 Tesla/2026.26';
const PROFILES = [
  { name: 'tesla 6x Fast4G', cpu: 6, net: FAST_4G, options: { viewport: { width: 773, height: 470 }, deviceScaleFactor: 1.53, userAgent: TESLA_UA } },
  { name: 'phone 4x Fast4G', cpu: 4, net: FAST_4G, options: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true } },
  { name: 'desktop', cpu: 1, options: { viewport: { width: 1440, height: 900 } } },
].filter(p => p.name.includes(ONLY));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const median = list => { const s = list.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : NaN; };

const WORDS = ['Quiet', 'Northern', 'Paper', 'Glass', 'Second', 'Cold', 'Small', 'Harbor', 'Coast', 'Hours', 'Cities', 'Orchard', 'Summer', 'Water', 'Lines', 'Road'];
const title = i => `${WORDS[i % 16]} ${WORDS[(i >> 4) % 16]} ${i}`;
function provider(posters) {
  const at = `http://${HOST}:${PORT + 1}`, groups = (n, label) => Array.from({ length: n }, (_, i) => ({ category_id: String(i + 1), category_name: `${label} ${i + 1}` }));
  const answers = {
    get_vod_streams: Array.from({ length: 8000 }, (_, i) => ({ stream_id: 100000 + i, name: `EN | ${title(i)} (${1980 + i % 45})`, stream_icon: `${at}/art/m${i}.jpg`, category_id: String(i % 60 + 1), added: String(1790000000 - i * 3600), rating: String(5 + i % 5), container_extension: 'mp4' })),
    get_series: Array.from({ length: 3000 }, (_, i) => ({ series_id: 300000 + i, name: `EN | ${title(i + 5)} Stories`, cover: `${at}/art/s${i}.jpg`, category_id: String(i % 40 + 1), last_modified: String(1790000000 - i * 7200), plot: 'A made-up series used to measure how fast lists load and scroll. '.repeat(3), rating: '7.4', releaseDate: '2024-01-01' })),
    get_live_streams: Array.from({ length: 5000 }, (_, i) => ({ stream_id: 500000 + i, name: `UK: ${title(i)} TV HD`, stream_icon: `${at}/art/l${i % 900}.jpg`, category_id: String(i % 80 + 1), epg_channel_id: `ch${i}`, tv_archive: i % 5 ? 0 : 1, tv_archive_duration: 3 })),
    get_vod_categories: groups(60, 'Films'), get_series_categories: groups(40, 'Shows'), get_live_categories: groups(80, 'Channels'),
  };
  const json = Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, JSON.stringify(v)]));
  return http.createServer((req, res) => {
    const u = new URL(req.url, at);
    setTimeout(() => {
      if (u.pathname.startsWith('/art/')) { const n = Number(u.pathname.replace(/\D/g, '')); res.writeHead(200, { 'content-type': 'image/jpeg' }); return res.end(posters[n % posters.length]); }
      if (u.pathname !== '/player_api.php') { res.writeHead(404); return res.end(); }
      const action = u.searchParams.get('action'), now = Math.floor(Date.now() / 1.8e6) * 1800;
      res.writeHead(200, { 'content-type': 'application/json' });
      if (action === 'get_short_epg' || action === 'get_simple_data_table') return res.end(JSON.stringify({ epg_listings: Array.from({ length: 6 }, (_, i) => ({ title: Buffer.from(`Programme ${i + 1}`).toString('base64'), description: Buffer.from('Made-up guide text.').toString('base64'), start_timestamp: String(now + i * 1800), stop_timestamp: String(now + (i + 1) * 1800) })) }));
      res.end(json[action] || JSON.stringify({ user_info: { auth: 1, status: 'Active' }, server_info: { url: HOST, server_protocol: 'http' } }));
    }, 40);
  });
}

async function startServer(dir, data) {
  const child = spawn(process.execPath, ['server/index.js'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NODE_ENV: 'production', HOST: '127.0.0.1', PORT: String(PORT), PUBLIC_URL: `http://127.0.0.1:${PORT}`, DATA_DIR: data, SETUP_TOKEN: 'speed-check-setup-token' } });
  let log = ''; child.stdout.on('data', d => { log += d; }); child.stderr.on('data', d => { log += d; });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) return child; } catch {} await sleep(100); }
  throw new Error(`Server did not start: ${log}`);
}
const stopServer = child => new Promise(resolve => { child.once('exit', resolve); child.kill(); });

const base = `http://127.0.0.1:${PORT}`;
async function seed() {
  const password = require('node:crypto').randomBytes(12).toString('hex');
  let cookie = '';
  const call = async (url, body) => {
    const r = await fetch(base + '/api' + url, { method: body ? 'POST' : 'GET', headers: { origin: base, cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
    if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
    if (!r.ok) throw new Error(`${url}: ${r.status} ${await r.text()}`);
    return r.json();
  };
  await call('/auth/setup', { setupToken: 'speed-check-setup-token', name: 'Speed', username: 'speedcheck', password });
  const { connection } = await call('/connections', { type: 'xtream', name: 'Big library', config: { url: `http://${HOST}:${PORT + 1}`, username: 'speed', password: 'speed' } });
  const page = (kind, n) => call(`/catalog?connectionId=${connection.id}&kind=${kind}&limit=${n}`).then(r => r.items);
  const movies = await page('movie', 80), live = await page('live', 20);
  for (const [i, item] of [...movies.slice(0, 40), ...live.slice(0, 8)].entries()) await call('/library/progress', { item, seconds: 600 + i * 10, duration: 5400 });
  for (const item of movies.slice(40, 80)) await call('/library/favorites', { item });
  return { cookie, call, connection };
}

const probe = () => {
  window.__long = []; window.__lcp = 0;
  new PerformanceObserver(l => window.__long.push(...l.getEntries().map(e => [e.startTime, e.duration]))).observe({ type: 'longtask', buffered: true });
  new PerformanceObserver(l => { window.__lcp = l.getEntries().at(-1).startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
  window.__until = (test, timeout = 60000) => new Promise((resolve, reject) => {
    const from = performance.now();
    const check = () => { if (test()) requestAnimationFrame(() => setTimeout(() => resolve(performance.now()))); else if (performance.now() - from > timeout) reject(new Error('timeout ' + test)); else requestAnimationFrame(check); };
    check();
  });
  window.__home = () => document.querySelector('.tp-home .tp-hero .tp-actions') && document.querySelector('.tp-home .tp-rail .tp-card');
  if (location.protocol.startsWith('http')) window.__ready = new Promise(r => addEventListener('DOMContentLoaded', r)).then(() => window.__until(window.__home));
};

async function newPage(context, profile) {
  const page = await context.newPage(), cdp = await context.newCDPSession(page), net = { requests: 0, bytes: 0, last: 0 };
  page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
  await cdp.send('Network.enable');
  cdp.on('Network.requestWillBeSent', () => { net.requests++; });
  cdp.on('Network.loadingFinished', e => { net.bytes += e.encodedDataLength; });
  const polls = new Set();
  cdp.on('Network.requestWillBeSent', e => { if (e.request.url.endsWith('/remote/state')) polls.add(e.requestId); else net.last = Date.now(); });
  cdp.on('Network.dataReceived', e => { if (!polls.has(e.requestId)) net.last = Date.now(); });
  if (profile.net) await cdp.send('Network.emulateNetworkConditions', profile.net);
  if (profile.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu });
  await page.addInitScript(probe);
  return { page, net, cdp };
}
async function load(context, profile, label, out) {
  const { page, net, cdp } = await newPage(context, profile);
  await page.goto(base + '/', { waitUntil: 'commit' });
  out[`${label}: Home usable (ms)`] = await page.evaluate(() => window.__ready);
  await quiet(net);
  Object.assign(out, await page.evaluate(label => ({ [`${label}: first contentful paint (ms)`]: performance.getEntriesByName('first-contentful-paint')[0]?.startTime, [`${label}: largest contentful paint (ms)`]: window.__lcp, [`${label}: long task total (ms)`]: window.__long.reduce((n, [, d]) => n + d, 0) }), label));
  out[`${label}: requests`] = net.requests; out[`${label}: KB received`] = net.bytes / 1024;
  return { page, net, cdp };
}
async function quiet(net, ms = 900) { const from = Date.now(); while (Date.now() - Math.max(net.last || 0, from) < ms && Date.now() - from < 25000) await sleep(100); }

const VIEWS = [
  ['Live TV', '.lv-row'], ['Movies', '.tp-hero .tp-actions'], ['Series', '.tp-hero .tp-actions'], ['YouTube', '.yt-page'], ['My List', '.ml-page .tp-card'], ['Home', '.tp-home .tp-rail .tp-card'], ['Settings', 'dialog[open]'],
];
const clickUntil = (page, label, target) => page.evaluate(async ([label, target]) => {
  const old = document.querySelector('main .tp'), button = label === 'Settings' ? [...document.querySelectorAll('.app-footer button')].at(-1) : document.querySelector(`.du-bar [aria-label="${label}"]`);
  const from = performance.now(); button.click();
  return await window.__until(() => { const el = document.querySelector(target); return el && (label === 'Settings' || !old?.isConnected); }) - from;
}, [label, target]);
async function scroll(page, key, out) {
  const box = page.viewportSize();
  await page.mouse.move(box.width / 4, box.height * 0.7);
  await page.evaluate(() => { window.__long = []; window.__frames = []; let last = performance.now(); window.__stop = false; const tick = t => { window.__frames.push(t - last); last = t; if (!window.__stop) requestAnimationFrame(tick); }; requestAnimationFrame(t => { last = t; requestAnimationFrame(tick); }); });
  for (let i = 0; i < 60; i++) { await page.mouse.wheel(0, i < 45 ? 160 : -160); await sleep(33); }
  await sleep(300);
  const r = await page.evaluate(() => { window.__stop = true; const f = window.__frames; return { dropped: f.reduce((n, d) => n + Math.max(0, Math.round(d / (1000 / 60)) - 1), 0) / f.reduce((n, d) => n + d / (1000 / 60), 0) * 100, worst: Math.max(...f), long: window.__long.reduce((n, [, d]) => n + d, 0) }; });
  out[`scroll ${key}: dropped frames (%)`] = r.dropped; out[`scroll ${key}: worst frame (ms)`] = r.worst; out[`scroll ${key}: long task total (ms)`] = r.long;
}

async function measure(browser, profile, cookie, shots) {
  const out = {}, context = await browser.newContext({ serviceWorkers: 'block', ...profile.options });
  const [name, value] = cookie.split('=');
  await context.addCookies([{ name, value: decodeURIComponent(value), url: base }]);
  const shot = async (page, label) => { if (shots) { await sleep(1200); await page.screenshot({ path: path.join(shots, `${profile.name.split(' ')[0]}-${label}.png`) }); } };
  const cold = await load(context, profile, 'cold', out);
  if (cold.page.errors.length) throw new Error(cold.page.errors.join('\n'));
  await cold.page.close();
  const { page, net } = await load(context, profile, 'reopened', out);
  await page.reload({ waitUntil: 'commit' }); out['reload: Home usable (ms)'] = await page.evaluate(() => window.__ready); await quiet(net);
  await shot(page, 'home'); await scroll(page, 'Home', out); await page.evaluate(() => scrollTo(0, 0));
  for (const round of ['first', 'again']) for (const [label, target] of VIEWS) {
    const before = { ...net };
    out[`${label} ${round} (ms)`] = await clickUntil(page, label, target);
    await quiet(net, 500);
    if (round === 'again') out[`${label} again: KB received`] = (net.bytes - before.bytes) / 1024;
    if (round === 'first') await shot(page, label.replace(' ', '-').toLowerCase());
    if (label === 'Settings') { await page.keyboard.press('Escape'); await sleep(300); await page.evaluate(() => document.querySelector('dialog[open] [aria-label="Close"]')?.click()); }
  }
  await clickUntil(page, 'Live TV', '.lv-row');
  await page.evaluate(async () => {
    const height = () => document.querySelector('.lv-list').offsetHeight;
    for (let last = 0; last < 98000;) {
      last = height();
      scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
      try { await window.__until(() => height() > last + 500, 8000); } catch { break; }
      scrollTo({ top: 0, behavior: 'instant' }); await new Promise(r => setTimeout(r, 100));
    }
  });
  out['Live TV list height (px)'] = await page.evaluate(() => document.querySelector('.lv-list').offsetHeight);
  out['Live TV rows in the page'] = await page.locator('.lv-row').count();
  await page.evaluate(() => scrollTo(0, 2000)); await quiet(net, 700); await scroll(page, 'Live TV (1000 rows)', out);
  await page.evaluate(() => scrollTo(0, 0)); await sleep(700);
  out['Live TV: select a channel (ms)'] = await page.evaluate(async () => { document.querySelector('.lv-dock')?.remove(); const row = document.querySelectorAll('.lv-row')[5], from = performance.now(); row.click(); return await window.__until(() => row.classList.contains('is-on')) - from; });
  await page.evaluate(() => document.querySelector('dialog[open] [aria-label^="Close"]')?.click());
  await page.goto(base + '/', { waitUntil: 'commit' }); await page.evaluate(() => window.__ready); await quiet(net);
  out['search: open (ms)'] = await page.evaluate(async () => { const from = performance.now(); document.querySelector('.du-bar [aria-label="Search everything"]').click(); return await window.__until(() => document.querySelector('.du-qs-field input')) - from; });
  await page.evaluate(() => { window.__typing = []; document.querySelector('.du-qs-field input').addEventListener('input', () => { const from = performance.now(); requestAnimationFrame(() => setTimeout(() => window.__typing.push(performance.now() - from))); }); });
  await page.locator('.du-qs-field input').pressSequentially('paper glass', { delay: 90 });
  out['search: last key to results (ms)'] = await page.evaluate(async () => { const from = performance.now(); return await window.__until(() => document.querySelectorAll('.du-qs-row').length > 5) - from; });
  await quiet(net, 500); await shot(page, 'search');
  out['search: slowest key to paint (ms)'] = await page.evaluate(() => Math.max(...window.__typing));
  await page.keyboard.press('Escape'); await sleep(400);
  out['tap to player mounted (ms)'] = await page.evaluate(async () => { const from = performance.now(); document.querySelector('.tp-cw').click(); return await window.__until(() => document.querySelector('dialog[class*=player]')) - from; });
  await shot(page, 'player');
  if (page.errors.length) throw new Error(page.errors.join('\n'));
  await context.close();
  return out;
}

async function api(s, dir, data, server, out) {
  const time = async (label, url, n = 5) => { const t = []; for (let i = 0; i < n; i++) { const from = performance.now(); await s.call(url); t.push(performance.now() - from); } out[label] = median(t); };
  await stopServer(server); server = await startServer(dir, data);
  const c = `connectionId=${s.connection.id}`;
  await time('server: movies page after restart (ms)', `/catalog?${c}&kind=movie&limit=12`, 1);
  await time('server: movies page (ms)', `/catalog?${c}&kind=movie&limit=12&sort=recent&artwork=prefer`);
  await time('server: channel page (ms)', `/catalog?${c}&kind=live&limit=100&page=3`);
  await time('server: search (ms)', `/catalog?${c}&kind=all&q=paper&limit=60&recursive=1`);
  return server;
}

(async () => {
  const browser = await chromium.launch(process.env.SPEED_CHROME ? { executablePath: process.env.SPEED_CHROME, args: ['--headless=new'] } : { channel: 'chromium' });
  const canvas = await browser.newPage({ viewport: { width: 500, height: 750 } }), posters = [];
  for (let i = 0; i < 24; i++) {
    await canvas.setContent(`<body style="margin:0;height:750px;background:conic-gradient(from ${i * 15}deg,hsl(${i * 47},60%,40%),hsl(${i * 91},70%,25%),hsl(${i * 13},50%,55%))"><svg width="500" height="750"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency=".35" numOctaves="3" seed="${i}"/></filter><rect width="500" height="750" filter="url(#n)" opacity=".35"/></svg>`);
    posters.push(await canvas.screenshot({ type: 'jpeg', quality: 72 }));
  }
  await canvas.close();
  const upstream = provider(posters).listen(PORT + 1, HOST), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tesplay-speed-'));
  console.log(`Posters average ${Math.round(posters.reduce((n, p) => n + p.length, 0) / posters.length / 1024)} KB; ${RUNS} runs; load ${os.loadavg()[0].toFixed(1)}`);
  const results = dirs.map(() => ({}));
  const add = (d, group, values) => { for (const [k, v] of Object.entries(values)) ((results[d][group] ??= {})[k] ??= []).push(v); };
  let server;
  try {
    for (let run = 0; run < RUNS; run++) for (const d of run % 2 ? dirs.keys().toArray().reverse() : dirs.keys()) {
      const data = path.join(tmp, `${run}-${d}`), shots = SHOTS && run === 0 ? path.join(path.resolve(SHOTS), String(d)) : '';
      if (shots) fs.mkdirSync(shots, { recursive: true });
      server = await startServer(dirs[d], data);
      const s = await seed(), values = {};
      server = await api(s, dirs[d], data, server, values); add(d, 'server', values);
      for (const profile of PROFILES) add(d, profile.name, await measure(browser, profile, s.cookie, shots));
      await stopServer(server); server = null;
      console.error(`run ${run + 1}/${RUNS} ${dirs[d]} done, load ${os.loadavg()[0].toFixed(1)}`);
    }
  } finally {
    if (server) await stopServer(server);
    await browser.close(); upstream.close(); upstream.closeAllConnections(); fs.rmSync(tmp, { recursive: true, force: true });
  }
  if (OUT) fs.writeFileSync(OUT, JSON.stringify({ dirs, runs: RUNS, results }, null, 1));
  const show = list => { const s = [...list].sort((a, b) => a - b); return `${median(list).toFixed(median(list) < 10 ? 1 : 0)} (${s[0].toFixed(0)}-${s.at(-1).toFixed(0)})`; };
  for (const group of Object.keys(results[0])) {
    console.log(`\n## ${group}\n| Measurement: median (lowest-highest) | ${dirs.map(d => path.basename(d)).join(' | ')} |\n|---|${dirs.map(() => '---|').join('')}`);
    for (const key of Object.keys(results[0][group])) console.log(`| ${key} | ${results.map(r => show(r[group][key] || [])).join(' | ')} |`);
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
