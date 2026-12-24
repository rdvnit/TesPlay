const { chromium } = require('playwright');
const { spawn } = require('child_process');
const { randomBytes } = require('crypto');
const fs = require('fs');
const path = require('path');

const OUT = path.resolve(process.argv[2] || 'visual-check-output');
const ART = path.join(__dirname, 'art');
const PORT = Number(process.env.VC_PORT || 4193);
const list = value => value ? value.split(',') : null;
const ONLY_SIZES = list(process.env.VC_SIZES), ONLY_SCREENS = list(process.env.VC_SCREENS);
const PASSWORD = randomBytes(12).toString('hex'), SETUP_TOKEN = randomBytes(12).toString('hex'), CODE = '2468';
const BUDGET = { radii: 6, fonts: 18, families: 2, inputs: 3 };
const TESLA_UA = 'Mozilla/5.0 (X11; GNU/Linux) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 Tesla/2026.26';
const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1';
const SIZES = {
  desktop: { viewport: { width: 1440, height: 900 } },
  wide: { viewport: { width: 1920, height: 1080 } },
  tesla: { viewport: { width: 773, height: 470 }, deviceScaleFactor: 1.53, userAgent: TESLA_UA },
  tablet: { viewport: { width: 820, height: 1180 }, hasTouch: true },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_UA },
};
const names = Object.keys(SIZES).filter(size => !ONLY_SIZES || ONLY_SIZES.includes(size));

const settle = page => page.evaluate(async () => {
  const wait = ms => new Promise(done => setTimeout(done, ms)), end = performance.now() + 5000;
  await wait(250);
  while (performance.now() < end && [...document.querySelectorAll('.busy, .spin')].some(e => e.checkVisibility())) await wait(100);
  await Promise.race([Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))), wait(900)]);
  await Promise.race([Promise.all([...document.images].filter(i => !i.complete && i.loading !== 'lazy').map(i => i.decode().catch(() => {}))), wait(800)]);
  await wait(150);
});

function audit(touch) {
  const zoom = Number(document.documentElement.style.zoom) || 1, W = innerWidth, H = innerHeight, out = [];
  const layer = [...document.querySelectorAll('dialog[open]')].pop() || document.querySelector('.du-qs, .pl-root') || document.body;
  const seen = e => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && r.bottom > 0 && r.top < H && r.right > 0 && r.left < W && e.checkVisibility({ opacityProperty: true, visibilityProperty: true }); };
  const name = e => `${e.tagName.toLowerCase()}${typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).slice(0, 3).join('.') : ''} "${(e.getAttribute('aria-label') || e.textContent || e.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 36)}"`;
  const add = (kind, e, extra = '') => out.push(`${kind}: ${name(e)} ${extra}`.trim());
  if (document.documentElement.scrollWidth > W + 1) out.push(`sideways scroll: page is ${document.documentElement.scrollWidth} px in ${W} px`);
  const rgba = value => { const m = value.match(/[\d.]+/g)?.map(Number) || [0, 0, 0, 0]; return [m[0], m[1], m[2], m[3] ?? 1]; };
  const over = (top, under) => [0, 1, 2].map(i => top[i] * top[3] + under[i] * (1 - top[3]));
  const luminance = c => { const [r, g, b] = c.map(v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const sets = { radii: new Set(), fonts: new Set(), families: new Set(), inputs: new Set() }, where = {};
  const note = (kind, value, e) => { if (!sets[kind].has(value)) { sets[kind].add(value); where[`${kind} ${value}`] = name(e); } };
  for (const e of layer.querySelectorAll('*')) {
    if (!seen(e) || e.closest('svg') && e.tagName !== 'svg') continue;
    const cs = getComputedStyle(e), r = e.getBoundingClientRect();
    const own = [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    if (cs.borderRadius !== '0px' && !cs.borderRadius.includes('%') && (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || cs.borderTopWidth !== '0px')) {
      const px = parseFloat(cs.borderRadius); note('radii', px * 2 >= Math.min(e.offsetHeight, e.offsetWidth) - 1 ? 'pill' : cs.borderRadius, e);
    }
    if (own) {
      note('fonts', `${cs.fontSize}/${cs.fontWeight}`, e); note('families', cs.fontFamily.split(',')[0], e);
      const range = document.createRange(); range.selectNodeContents(e); const t = range.getBoundingClientRect();
      const clip = cs.overflowX !== 'visible' && cs.textOverflow !== 'ellipsis' && cs.webkitLineClamp === 'none';
      if (clip && !/auto|scroll/.test(cs.overflowX) && (e.scrollWidth > e.clientWidth + 2 || e.scrollHeight > e.clientHeight + 4) && !e.closest('.visually-hidden')) add('text cut off', e, `${e.scrollWidth}x${e.scrollHeight} in ${e.clientWidth}x${e.clientHeight}`);
      if (cs.overflowX === 'visible' && !['inline'].includes(cs.display) && t.width > r.width + 3 && !e.querySelector('select')) add('text wider than its box', e, `${Math.round(t.width)} in ${Math.round(r.width)}`);
      let bg = [0, 0, 0, 0], picture = false; const stack = [];
      for (let p = e; p; p = p.parentElement) { const s = getComputedStyle(p); if (s.backgroundImage !== 'none' || p.querySelector(':scope > img')) picture = true; const c = rgba(s.backgroundColor); if (c[3]) stack.push(c); if (c[3] === 1) break; }
      bg = stack.reverse().reduce((under, c) => over(c, under), [10, 10, 10]);
      const fg = over(rgba(cs.color), bg), a = luminance(fg), b = luminance(bg), ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      if (!picture && !e.closest(':disabled, [aria-disabled=true], [inert]') && cs.webkitTextFillColor !== 'rgba(0, 0, 0, 0)' && ratio < (parseFloat(cs.fontSize) >= 24 ? 3 : 4.5)) add('low contrast', e, ratio.toFixed(1));
    }
    if (e.matches('input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]), textarea')) note('inputs', `${Math.round(e.offsetHeight)} ${cs.borderRadius}`, e);
    if (e.tagName === 'IMG' && e.complete && !e.naturalWidth) add('broken image', e, e.currentSrc.slice(0, 80));
  }
  const controls = [...layer.querySelectorAll('button, a[href], input, select, [role=switch], [role=radio], summary')].filter(e => seen(e) && !e.disabled && !e.closest('[inert]') && getComputedStyle(e).pointerEvents !== 'none');
  for (const e of controls) {
    if (!(e.getAttribute('aria-label') || e.textContent.trim() || e.labels?.length || e.title || e.getAttribute('aria-labelledby'))) add('no name', e);
    let r = e.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    if (cx < 0 || cy < 0 || cx > W || cy > H) continue;
    let scrolledAway = false;
    for (let p = e.parentElement; p && !scrolledAway; p = p.parentElement) if (getComputedStyle(p).overflowY !== 'visible' || getComputedStyle(p).overflowX !== 'visible') { const b = p.getBoundingClientRect(); scrolledAway = cy < b.top || cy > b.bottom || cx < b.left || cx > b.right; }
    if (scrolledAway) continue;
    const top = document.elementFromPoint(cx, cy), hit = p => p && (p === e || e.contains(p) || p.contains(e) && p.tagName === 'LABEL' || e.labels && [...e.labels].some(l => l.contains(p)));
    if (top && !hit(top) && !top.closest('.tp-nav, .toast, .pl-root, .lv-catpill, .tp-sheet-head, .rm-tabs, .lv-cats, .pl-menu') && !e.matches('.du-qs-scrim') && !top.contains(e) && !(e.getAttribute('aria-label') && top.closest('button')?.getAttribute('aria-label') === e.getAttribute('aria-label'))) add('covered', e, `by ${name(top)}`);
    if (touch && hit(top) && !(e.tagName === 'A' && getComputedStyle(e).display === 'inline')) {
      const reach = (dx, dy) => { let n = 0; while (n < 24 && hit(document.elementFromPoint(cx + dx * n * zoom, cy + dy * n * zoom))) n++; return n; };
      const label = e.type === 'checkbox' && e.closest('label')?.getBoundingClientRect(), big = label && label.height / zoom >= 43 && label.width / zoom >= 43;
      const measure = () => [big || r.height / zoom >= 44 ? 44 : reach(0, 1) + reach(0, -1), big || r.width / zoom >= 44 ? 44 : reach(1, 0) + reach(-1, 0)];
      let [h, w] = measure();
      if (h < 43 || w < 43) { e.scrollIntoView({ block: 'center', inline: 'center' }); r = e.getBoundingClientRect(); cx = r.left + r.width / 2; cy = r.top + r.height / 2; [h, w] = measure(); }
      const cutOff = r.top < 24 || r.bottom > H - 24 || r.left < 24 && w < 43 || r.right > W - 24 && w < 43;
      if (!cutOff && (h < 43 || w < 43)) add('small target', e, `${Math.round(r.width / zoom)}x${Math.round(r.height / zoom)}, reach ${w}x${h}`);
    }
  }
  const uneven = [...document.querySelectorAll('.tp-rail')].filter(seen).filter(rail => new Set([...rail.querySelectorAll(':scope > * .tp-thumb')].map(t => Math.round(t.getBoundingClientRect().width))).size > 2);
  for (const rail of uneven) add('tiles of different widths', rail);
  return { ...Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, [...v]])), where, out: [...new Set(out)] };
}

const api = (page, url, body, method = body ? 'POST' : 'GET') => page.evaluate(async ([url, body, method]) => {
  const r = await fetch(`/api${url}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); return r.json();
}, [url, body, method]);
const button = (page, name, exact = true) => page.getByRole('button', { name, exact }).filter({ visible: true }).first();
const click = (page, name, exact) => button(page, name, exact).click({ timeout: 4000 });
const css = (page, selector) => page.locator(selector).filter({ visible: true }).first().click({ timeout: 4000 });
const row = (page, text) => page.locator('dialog[open] .tp-li', { hasText: text }).last();
const down = (page, selector, amount = 1e5) => page.locator(selector).last().evaluate((e, y) => e.scrollBy(0, y), amount);
const fail = (page, pattern, status = 500, body = { error: 'The server could not complete this request.' }) => page.route(pattern, r => r.fulfill({ status, json: body }));

const SCREENS = {
  home: ['?view=home'],
  'home-rows': ['?view=home', p => p.evaluate(() => scrollBy(0, innerHeight * 0.9))],
  'home-rows-2': ['?view=home', p => p.evaluate(() => scrollBy(0, innerHeight * 1.9))],
  'home-end': ['?view=home', async p => { for (let i = 0; i < 12; i++) { await p.evaluate(() => scrollBy(0, innerHeight)); await p.waitForTimeout(120); } }],
  'home-customise': ['?view=home', async p => { await p.evaluate(() => scrollTo(0, 1e6)); await p.getByRole('button', { name: /Customi[sz]e/ }).first().click(); }],
  'home-loading': ['?view=home', async p => { await p.waitForTimeout(300); }, { before: p => p.route(/\/api\/(catalog|plex)/, r => setTimeout(() => r.continue().catch(() => {}), 9000)), fresh: true, quick: true }],
  'home-error': ['?view=home', null, { before: p => fail(p, /\/api\/connections$/), fresh: true, expect: true }],
  live: ['?view=live'],
  'live-guide': ['?view=live', p => p.getByRole('radio', { name: 'Guide' }).click()],
  'live-grid': ['?view=live', p => p.getByRole('radio', { name: 'Grid' }).click()],
  'live-error': ['?view=live', null, { before: p => fail(p, /\/api\/(catalog|channels)/, 502, { error: 'The provider did not answer in time.' }), fresh: true, expect: true }],
  movies: ['?view=movies'],
  'movies-rows': ['?view=movies', p => p.evaluate(() => scrollBy(0, innerHeight))],
  series: ['?view=series'],
  'series-rows': ['?view=series', p => p.evaluate(() => scrollBy(0, innerHeight))],
  youtube: ['?view=apps'],
  'youtube-rows': ['?view=apps', p => p.evaluate(() => scrollBy(0, innerHeight))],
  list: ['?view=list'],
  history: ['?view=history'],
  search: ['?view=home', async p => { await click(p, 'Search everything'); }],
  'search-results': ['?view=home', async p => { await click(p, 'Search everything'); await p.locator('.du-qs-field input').fill('harbor'); await p.waitForTimeout(1200); }],
  'search-none': ['?view=home', async p => { await click(p, 'Search everything'); await p.locator('.du-qs-field input').fill('zzzz'); await p.waitForTimeout(1200); }],
  settings: ['?settings=playback'],
  'settings-end': ['?settings=playback', async p => { await down(p, 'dialog .du-st-main'); await down(p, 'dialog .du-st'); }],
  'settings-accounts': ['?settings=accounts'],
  'settings-accounts-end': ['?settings=accounts', async p => { await down(p, 'dialog .du-st-main'); await down(p, 'dialog .du-st'); }],
  'settings-sources': ['?settings=sources'],
  'settings-sources-list': ['?settings=sources', async p => { await down(p, 'dialog .du-st-main', 420); await down(p, 'dialog .du-st', 420); }],
  'settings-server': ['?settings=server'],
  'settings-server-end': ['?settings=server', async p => { await down(p, 'dialog .du-st-main'); await down(p, 'dialog .du-st'); }],
  connections: ['?view=connections'],
  'connections-end': ['?view=connections', p => p.evaluate(() => scrollTo(0, 1e6))],
  profiles: ['?view=home', p => css(p, '.du-avatar')],
  'profiles-add': ['?view=home', async p => { await css(p, '.du-avatar'); await click(p, 'Add'); }],
  'profiles-edit': ['?view=home', async p => { await css(p, '.du-avatar'); await click(p, 'Edit'); }],
  'profile-pin': ['?view=home', async p => { await css(p, '.du-avatar'); await p.getByRole('button', { name: /Switch to Noor/ }).click(); }],
  'profile-pin-wrong': ['?view=home', async p => { await css(p, '.du-avatar'); await p.getByRole('button', { name: /Switch to Noor/ }).click(); await p.locator('.pf-codeinput').fill('1111'); await click(p, 'Continue'); }, { expect: true }],
  'profile-editor': ['?view=home', async p => { await css(p, '.du-avatar'); await click(p, 'Edit'); await click(p, 'Edit Noor'); }],
  'profile-editor-end': ['?view=home', async p => { await css(p, '.du-avatar'); await click(p, 'Edit'); await click(p, 'Edit Noor'); await down(p, 'dialog .tp-sheet-body'); }],
  'profile-remove': ['?view=home', async p => { await css(p, '.du-avatar'); await click(p, 'Edit'); await click(p, 'Edit Noor'); await click(p, 'Remove profile'); }],
  footer: ['?view=list', p => p.evaluate(() => scrollTo(0, 1e6))],
  'screen-check': ['?screen-check=1'],
  password: ['account/password'],
  connect: ['connect'],
  'connect-form': ['connect', null, { url: async p => { const v = await api(p, '/setup-codes', {}); return `connect?c=${v.code}`; } }],
  'connect-bad': ['connect?c=AAAA2222', null, { expect: true }],
  remote: ['?view=remote'],
};

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const executablePath = process.env.VC_CHROMIUM;
  const browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}) });
  const failures = [], totals = { radii: new Set(), fonts: new Set(), families: new Set(), inputs: new Set() }, where = {};
  const servers = [];
  const stop = () => servers.forEach(s => s.kill());
  process.on('exit', stop);
  await Promise.all(names.map(async (size, index) => {
    const port = PORT + index * 100, base = `http://127.0.0.1:${port}/`;
    const start = async (port, env = {}) => {
      const child = spawn(process.execPath, [path.join(__dirname, 'server.mjs')], { env: { ...process.env, ...env, PORT: String(port), VC_PASSWORD: PASSWORD, VC_SETUP_TOKEN: SETUP_TOKEN }, stdio: ['ignore', 'pipe', 'inherit'] });
      servers.push(child);
      await new Promise((done, bad) => { child.stdout.on('data', d => String(d).includes('ready') && done()); child.once('exit', code => bad(new Error(`server for ${size} stopped (${code})`))); });
      return child;
    };
    const child = await start(port);
    const context = await browser.newContext({ ...SIZES[size], baseURL: base });
    const touch = size === 'tesla' || size === 'phone';
    let screen = 'sign-in', expected = false;
    const report = message => failures.push(`${size}/${screen}: ${message}`);
    const open = async (where = context) => {
      const page = await where.newPage();
      page.setDefaultTimeout(6000);
      page.on('pageerror', e => report(`page error ${e.message}`));
      page.on('console', m => { if (!expected && ['error', 'warning'].includes(m.type()) && !(/Failed to load resource/.test(m.text()))) report(`console ${m.type()} ${m.text().slice(0, 200)}`); });
      page.on('response', r => { if (r.status() === 401 && /\/api\/(connections|library\/state|settings)$/.test(r.url())) return; if (r.status() >= 400 && !expected && !r.url().includes(offline)) report(`request ${r.status()} ${r.url().replace(base, '/').slice(0, 140)}`); });
      await page.route(/\/api\/media\/a_/, r => { const n = [...r.request().url()].reduce((sum, c) => sum + c.charCodeAt(0), 0); return r.fulfill({ path: path.join(ART, `slot-${n % 6}.svg`), contentType: 'image/svg+xml' }); });
      await page.route('**/api/setup-codes', async r => {
        if (r.request().method() !== 'POST') return r.continue();
        if (!setup || Date.now() - setup.at > 240000) setup = { at: Date.now(), reply: await r.fetch() };
        return r.fulfill({ response: setup.reply });
      });
      await page.route('https://image.tmdb.org/**', r => r.fulfill({ path: path.join(ART, 'slot-2.svg'), contentType: 'image/svg+xml' }));
      return page;
    };
    let offline = 'no-offline-source', setup = null;
    const shoot = async (page, quick) => {
      if (!quick) await settle(page);
      await page.screenshot({ path: path.join(OUT, `${size}-${screen}.png`) });
      const s = await page.evaluate(audit, touch);
      for (const k of Object.keys(totals)) s[k].forEach(v => totals[k].add(v));
      for (const [k, v] of Object.entries(s.where)) where[k] ||= `${size}/${screen}: ${v}`;
      s.out.forEach(report);
    };
    let page = await open();
    await page.goto(base); await settle(page);
    await shoot(page);
    screen = 'sign-in-form';
    if (!await page.locator('input[name=password]').count()) await page.getByRole('button', { name: /Use username and password/ }).click();
    await page.fill('input[name=username]', 'visualcheck'); await page.fill('input[name=password]', 'wrong password');
    expected = true; await page.locator('form button.primary').click(); await page.waitForTimeout(500); await shoot(page); expected = false;
    await page.fill('input[name=password]', PASSWORD); await page.locator('form button.primary').click();
    screen = 'who-is-watching'; expected = true; await page.locator('.pf-title').waitFor(); await shoot(page); expected = false;
    offline = (await api(page, '/connections')).connections.find(c => c.type === 'emby')?.id || offline;
    for (const item of (await api(page, `/catalog?connectionId=${(await api(page, '/connections')).connections.find(c => c.type === 'plex').id}&kind=movie&parentId=${Buffer.from('/library/sections/1/all').toString('base64url')}&limit=8`)).items.slice(4)) await api(page, '/library/favorites', { item });
    for (const [name, [url, act, options = {}]] of Object.entries({ ...SCREENS, ...require('./flows.cjs')({ api, button, click, css, row, down, fail, CODE, PASSWORD }) })) {
      if (ONLY_SCREENS && !ONLY_SCREENS.some(s => name === s || s.endsWith('*') && name.startsWith(s.slice(0, -1)))) continue;
      screen = name; expected = !!options.expect;
      let site = base, extra = null;
      if (options.server) {
        site = `http://127.0.0.1:${port + 50}/`;
        extra = await start(port + 50, options.server);
      }
      const alone = options.own ? await browser.newContext({ ...SIZES[size], ...(typeof options.own === 'object' ? options.own : {}), baseURL: site }) : null;
      const next = await open(alone || context);
      try {
        await next.addInitScript(([fresh]) => { if (fresh) Object.keys(localStorage).filter(k => /home|preview/.test(k)).forEach(k => localStorage.removeItem(k)); }, [!!options.fresh]);
        await next.addInitScript(user => sessionStorage.setItem('tesplay:profile-asked', user), (await api(page, '/auth/status')).user.id);
        if (options.before) await options.before(next);
        await next.goto(site + (options.url ? await options.url(page) : url), { waitUntil: 'load' });
        if (!options.quick) await settle(next);
        if (act) await act(next, { size, touch, base: site, page, context: alone || context });
        await shoot(next, options.quick);
        if (options.after) await options.after(next, { page });
      } catch (e) { report(`could not open: ${e.message.split('\n').slice(0, 3).join(' ')}`); await next.screenshot({ path: path.join(OUT, `${size}-${screen}.png`) }).catch(() => {}); }
      expected = true; await next.close(); await alone?.close(); extra?.removeAllListeners('exit'); extra?.kill(); expected = false;
    }
    await context.close(); child.removeAllListeners('exit'); child.kill();
  }));
  await browser.close();
  for (const [k, max] of Object.entries(BUDGET)) if (totals[k].size > max) failures.push(`${totals[k].size} distinct ${k} (budget ${max}): ${[...totals[k]].join(', ')}`);
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ totals: Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, [...v]])), failures, where }, null, 1));
  console.log(`Screenshots and report in ${OUT}`);
  if (failures.length) { console.error(`Visual check failed:\n- ${failures.join('\n- ')}`); process.exit(1); }
  console.log('Visual check passed.');
})().catch(error => { console.error(error); process.exit(1); });
