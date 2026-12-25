module.exports = ({ api, button, click, css, row, down, fail, CODE, PASSWORD }) => {
  const connection = async (page, type) => (await api(page, '/connections')).connections.find(c => c.type === type);
  const details = title => async p => { await click(p, 'Search everything'); await p.locator('.du-qs-field input').fill(title); await p.locator('.du-qs-row', { hasText: title }).first().waitFor({ timeout: 6000 }); await p.waitForTimeout(900);
    await p.locator('.du-qs-row', { hasText: title }).first().click(); await p.locator('.tp-details').waitFor({ timeout: 6000 }); await p.waitForTimeout(1800); };
  const source = name => async p => { await row(p, name).click(); await p.waitForTimeout(300); };
  const browse = name => async p => { await source(name)(p); await row(p, 'Browse').click(); await p.waitForTimeout(1500); };
  const add = name => async p => { await click(p, `Add ${name}`); await p.waitForTimeout(700); };
  const then = (...steps) => async (p, context) => { for (const step of steps) { await step(p, context); await p.waitForTimeout(350); } };
  const plexSection = name => async p => { await p.locator('.library-sidebar .sidebar-link', { hasText: name }).first().click({ timeout: 4000 }); await p.waitForTimeout(1200); };
  const plexFolder = plexSection('Films');
  const cover = p => down(p, 'dialog.tp-details .modal-content, dialog.tp-details');
  const coverBy = share => p => p.evaluate(share => { for (const e of document.querySelectorAll('dialog.tp-details, dialog.tp-details *')) if (e.scrollHeight > e.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(e).overflowY)) { e.scrollTop = (e.scrollHeight - e.clientHeight) * share; return; } }, share);
  const member = async p => { await api(p, '/auth/login', { username: 'guest', password: PASSWORD }); await p.goto(p.url()); await p.waitForTimeout(1500); };
  const signIn = async (p, username = 'visualcheck') => {
    const reply = await p.context().request.post('/api/auth/login', { data: { username, password: PASSWORD } });
    await p.addInitScript(user => sessionStorage.setItem('tesplay:profile-asked', user), (await reply.json()).user.id);
  };
  const flows = {
    'details-film': ['?view=home', details('Low Tide')],
    'details-film-info': ['?view=home', then(details('Low Tide'), coverBy(0.5))],
    'details-film-end': ['?view=home', then(details('Low Tide'), coverBy(1))],
    'details-long-title': ['?view=home', details('The Extraordinary Voyage')],
    'details-options': ['?view=home', then(details('Low Tide'), p => click(p, 'Audio, subtitles and quality'))],
    'details-series': ['?view=home', details('Harbor Station')],
    'details-series-episodes': ['?view=home', then(details('Harbor Station'), coverBy(0.4))],
    'details-loading': ['?view=home', details('Low Tide'), { before: p => p.route(/\/api\/playback\/options/, () => {}) }],
    'details-error': ['?view=home', details('Low Tide'), { before: p => fail(p, /\/api\/playback\/options/, 502, { error: 'The provider did not answer in time.' }), expect: true }],
    'source-actions': ['?settings=sources', source('Demo cinema')],
    'source-test': ['?settings=sources', then(source('Demo cinema'), p => row(p, 'Test the connection').click())],
    'source-edit': ['?settings=sources', then(source('Harbor IPTV'), p => row(p, 'Edit').click(), p => p.waitForTimeout(600))],
    'source-categories': ['?settings=sources', then(source('Harbor IPTV'), p => row(p, 'Choose categories').click(), p => p.waitForTimeout(900))],
    'source-plex-server': ['?settings=sources', then(source('Demo cinema'), p => row(p, 'Choose Plex server').click(), p => p.waitForTimeout(900))],
    'source-plex-profile': ['?settings=sources', then(source('Demo cinema'), p => row(p, 'Choose Plex profile').click(), p => p.waitForTimeout(900))],
    'source-remove': ['?settings=sources', then(source('Test videos'), p => row(p, 'Remove source').click())],
    'source-stremio': ['?settings=sources', then(source('Stremio'), p => row(p, 'Edit').click(), p => p.waitForTimeout(900))],
    'source-add-list': ['?settings=sources', p => button(p, 'Add IPTV').scrollIntoViewIfNeeded()],
    'member-connections': ['?view=connections', member, { own: true }],
    'member-settings': ['?settings=root', member, { own: true }],
    'library-plex': ['?settings=sources', browse('Demo cinema')],
    'library-plex-folder': ['?settings=sources', then(browse('Demo cinema'), plexFolder)],
    'library-plex-mixed-episodes': ['?settings=sources', then(browse('Demo cinema'), plexSection('TV shows'), plexSection('Continue Watching'))],
    'home-plex-unavailable': ['?view=home', async p => { await p.getByRole('heading', { name: 'Demo cinema', exact: true }).scrollIntoViewIfNeeded(); await p.waitForTimeout(600); }, { before: p => fail(p, /\/api\/catalog\?.*parentId=[^&]/, 502, { error: 'The provider did not answer in time.' }), fresh: true, expect: true }],
    'library-iptv': ['?settings=sources', browse('Harbor IPTV')],
    'library-jellyfin': ['?settings=sources', browse('Den shelf')],
    'library-local': ['?settings=sources', browse('Test videos')],
    'library-stremio': ['?settings=sources', browse('Stremio')],
    'library-offline': ['?settings=sources', browse('Offline shelf'), { expect: true }],
    'dvr-now': ['?view=home', p => click(p, 'Recordings')],
    'youtube-subscriptions': ['?view=apps', p => p.getByRole('radio', { name: 'Subscriptions' }).or(p.getByRole('button', { name: 'Subscriptions' })).first().click()],
    'youtube-playlists': ['?view=apps', p => p.getByRole('radio', { name: 'Playlists' }).or(p.getByRole('button', { name: 'Playlists' })).first().click()],
    'youtube-watched': ['?view=apps', p => p.getByRole('radio', { name: 'Watched' }).or(p.getByRole('button', { name: 'Watched' })).first().click()],
    'youtube-search': ['?view=apps', async p => { await p.locator('.yt-search input').fill('boat'); await p.keyboard.press('Enter'); await p.waitForTimeout(1200); }],
    'youtube-search-none': ['?view=apps', async p => { await p.locator('.yt-search input').fill('zzzz'); await p.keyboard.press('Enter'); await p.waitForTimeout(1200); }],
    'live-categories': ['?view=live', p => css(p, '.lv-catpill')],
    'live-edit': ['?view=live', p => click(p, 'Edit')],
    'live-search-none': ['?view=live', async p => { await p.locator('.lv-search input').fill('zzzz'); await p.waitForTimeout(900); }],
    'refresh-dialog': ['?view=live', p => css(p, 'button[aria-label^="Refresh"]')],
    'pair-phone': ['?settings=account', then((p, { size }) => row(p, size === 'phone' ? 'Open the remote' : 'Pair a phone').click(), p => p.waitForTimeout(900))],
    'account-add': ['?settings=household', then(p => row(p, 'Add account').click(), p => p.waitForTimeout(600))],
    'account-password': ['?settings=account', then(p => row(p, 'Password').click(), p => p.waitForTimeout(600))],
    'account-forgot': ['?settings=household', then(p => row(p, 'Forgot a password').click(), p => p.waitForTimeout(600))],
    'account-edit': ['?settings=household', then(p => row(p, 'Guest').click(), p => p.waitForTimeout(600))],
    'household-google': ['?settings=household', p => row(p, 'Owner ·').click()],
    'profile-ages': ['?settings=profiles', p => row(p, 'Age limits and locks').click()],
    'profile-ages-editor': ['?settings=profiles', then(p => row(p, 'Age limits and locks').click(), p => row(p, 'Noor').click())],
    'profile-household-code': ['?settings=profiles', p => row(p, 'Household code').click()],
    'settings-customise-home': ['?settings=home', then(p => row(p, 'Customize Home').click(), p => p.getByRole('heading', { name: 'Customize Home' }).waitFor())],
    'settings-edit-live': ['?settings=home', then(p => row(p, 'Channels and categories').click(), p => p.locator('.lv-editrow').first().waitFor())],
    'settings-back': ['?settings=root', then(p => p.locator('[data-settings="screen"]').click(), async (p, { size }) => { if (size === 'phone') await click(p, 'Back to Settings'); })],
    toast: ['?view=home', async p => { await click(p, 'Crunchyroll', false); await p.waitForTimeout(300); }],
    reminder: ['?view=live', null, { before: async p => { const page = p; await page.addInitScript(() => { const now = Math.floor(Date.now() / 1000), id = sessionStorage.getItem('vc:identity'); if (id) localStorage.setItem(`tesplay:reminders:${id}`, JSON.stringify([{ key: 'vc', channel: { id: '1', type: 'live', title: 'NPO 1 HD', source: 'Harbor IPTV' }, programme: { start: now, end: now + 3600, title: 'Football: Rotterdam against Utrecht, second half' } }])); }); await page.goto('/'); await page.evaluate(async () => { const a = await (await fetch('/api/auth/status')).json(); sessionStorage.setItem('vc:identity', `${a.user.id}:${a.activeProfileId}`); }); } }],
    fatal: ['?view=home', null, { before: p => fail(p, /\/api\/auth\/status/, 503, { error: 'The server is starting.' }), expect: true }],
    boot: ['?view=home', null, { before: p => p.route(/\/api\/auth\/status/, () => {}), quick: true }],
    'connect-plex': ['connect', p => css(p, 'button:has-text("Plex")'), { url: async p => `connect?c=${(await api(p, '/setup-codes', {})).code}` }],
    'connect-jellyfin': ['connect', p => css(p, 'button:has-text("Jellyfin")'), { url: async p => `connect?c=${(await api(p, '/setup-codes', {})).code}` }],
    player: ['?view=home', async p => { await details('Episode 1')(p).catch(() => {}); if (!await p.locator('.player-modal').count()) await p.getByRole('button', { name: /^(Play|Resume)/ }).filter({ visible: true }).last().click(); await p.waitForTimeout(2500);
      const passengers = p.getByRole('button', { name: /Play for passengers/ }); if (await passengers.count()) { await passengers.click(); await p.waitForTimeout(1500); } await p.mouse.move(210, 210); await p.mouse.move(230, 220); }],
  };
  for (const [name, title] of [['plex', 'Plex'], ['iptv', 'IPTV'], ['jellyfin', 'Jellyfin'], ['emby', 'Emby'], ['channels', 'Channels DVR'], ['youtube', 'YouTube'], ['drive', 'Google Drive'], ['stremio', 'Stremio']]) flows[`add-${name}`] = ['?settings=sources', add(title)];
  flows['tile-menu'] = ['?view=movies', async p => { const tile = p.locator('.lib-tile .tp-card').filter({ visible: true }).first(); await tile.scrollIntoViewIfNeeded(); await tile.click({ button: 'right' }); await p.waitForTimeout(500); }];
  flows['programme-guide'] = ['?settings=sources', async (p, c) => { await flows['library-iptv'][1](p, c); await click(p, 'Program guide', false); await p.waitForTimeout(900); }];
  flows['page-recovery'] = ['?view=movies', null, { before: p => p.route(/assets\/Movies-.*\.js/, r => r.abort()), expect: true }];
  flows.approval = ['', null, { url: async p => { const link = new URL((await api(p, '/auth/qr/init', {})).verificationUrl); return link.search + link.hash; } }];
  flows['remote-paired'] = ['?view=remote', async (p, { page }) => { await p.waitForTimeout(1500); const screen = p.locator('.rm-screen, .remote-screens button').first(); if (await screen.count()) await screen.click(); await p.waitForTimeout(1500); }, { own: true, before: p => signIn(p) }];
  const rear = { viewport: { width: 1280, height: 620 }, screen: { width: 1280, height: 720 }, deviceScaleFactor: 1, isMobile: false, hasTouch: true, userAgent: 'Mozilla/5.0 (X11; GNU/Linux) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 Tesla/2026.26' };
  flows['rear-pair'] = ['', p => p.waitForTimeout(1200), { own: rear }];
  const remoteTab = name => async (p, c) => { await flows['remote-paired'][1](p, c); await p.locator('.rm-tab', { hasText: name }).click(); await p.waitForTimeout(1800); };
  for (const [name, tab] of [['library', 'Library'], ['search', 'Search'], ['video', 'Your video']]) flows[`remote-${name}`] = ['?view=remote', remoteTab(tab), { own: true, before: p => signIn(p) }];
  flows['remote-end'] = ['?view=remote', async (p, c) => { await flows['remote-paired'][1](p, c); await p.evaluate(() => scrollTo(0, 1e5)); }, { own: true, before: p => signIn(p) }];
  flows['rear-connected'] = ['', async (p, { base }) => { await p.waitForTimeout(1500);
    const phone = await p.context().browser().newContext({ baseURL: base });
    try {
      await phone.request.post('/api/auth/login', { data: { username: 'visualcheck', password: PASSWORD } });
      const { screens } = await (await phone.request.get('/api/remote/screens')).json();
      for (const screen of screens) await phone.request.post('/api/remote/connect', { data: { screenId: screen.id } });
      await p.locator('.rear-status.connected').waitFor({ timeout: 8000 });
    } finally { await phone.close(); } }, { own: rear, before: p => signIn(p) }];
  flows['rear-error'] = ['', p => p.waitForTimeout(800), { own: rear, before: p => fail(p, /\/api\/auth\/qr\/init/, 503, { error: 'The server is starting. Try again in a moment.' }), expect: true }];
  flows['account-permissions'] = ['?settings=household', async (p, c) => { await flows['account-edit'][1](p, c); await p.getByRole('button', { name: 'Share Harbor IPTV' }).click(); await p.locator('.grant-permissions:not(:disabled)').first().click(); await p.waitForTimeout(900); }];
  flows['stremio-sources'] = ['?settings=sources', async (p, c) => {
    const { id } = await connection(p, 'stremio'), item = { id: 'ttmovie1', title: 'Low Tide', type: 'movie', providerType: 'stremio', connectionId: id, source: 'Stremio' };
    await p.route(url => url.pathname === '/api/catalog' && url.searchParams.get('connectionId') === id, r => r.fulfill({ json: { items: [item], categories: [], hasMore: false } }));
    await p.route(url => url.pathname === '/api/playback/options', r => r.fulfill({ json: { audio: [], subtitles: [], qualities: [], sources: [
      { id: 'a', label: '1080p', addon: 'My sources', description: 'H.264, 6 Mbps' }, { id: 'b', label: '720p', addon: 'My sources' },
      { id: 'c', label: '4K', addon: 'My sources', unavailable: true, unavailableReason: 'This format does not play in this browser.' }] } }));
    await flows['library-stremio'][1](p, c); await p.locator('.lib-tile button, .media-card button').filter({ visible: true }).first().click({ button: 'right' }); await p.waitForTimeout(600);
    await row(p, 'Play').click();
    await p.locator('.stremio-sources-dialog .stremio-source').first().waitFor({ timeout: 5000 }); }];
  flows['first-setup'] = ['', null, { own: true, server: { VC_FRESH: '1' } }];
  flows['home-empty'] = ['?view=home', null, { own: true, server: { VC_EMPTY: '1' }, before: p => signIn(p) }];
  flows['connections-empty'] = ['?view=connections', null, { own: true, server: { VC_EMPTY: '1' }, before: p => signIn(p) }];
  for (const view of ['live', 'movies', 'series', 'apps', 'list']) flows[`${view}-empty`] = [`?view=${view}`, null, { own: true, server: { VC_EMPTY: '1' }, before: p => signIn(p) }];
  flows['player-menu'] = ['?view=home', async (p, c) => { await flows.player[1](p, c); await p.evaluate(() => document.querySelector('button[aria-label^="Settings"]')?.click()); }];
  flows['player-notice'] = ['?view=home', async p => { await details('Episode 1')(p).catch(() => {}); if (!await p.locator('.player-modal').count()) await p.getByRole('button', { name: /^(Play|Resume)/ }).filter({ visible: true }).last().click(); await p.waitForTimeout(1500); }];
  return flows;
};
