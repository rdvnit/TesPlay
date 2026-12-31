import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/index.js';
import { databaseFile, renameOldDatabase } from '../server/database-file.js';

const setup = { name: 'Owner', username: 'owner', password: 'old name fixture password', setupToken: 'fixture-setup' };

async function start(t, dataDir) {
  const instance = await createApp({ dataDir, setupToken: setup.setupToken, quiet: true });
  const server = instance.app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  let open = true;
  const stop = async () => {
    if (!open) return;
    open = false;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    instance.close();
  };
  t.after(stop);
  return { base: `http://127.0.0.1:${server.address().port}`, stop };
}

test('an installation from before the rename keeps its account and stays signed in', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tesplay-old-name-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const first = await start(t, dataDir);
  const created = await fetch(`${first.base}/api/auth/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(setup) });
  assert.equal(created.status, 201);
  const token = /tesplay_session=([^;]+)/.exec(created.headers.get('set-cookie'))[1];
  await first.stop();
  renameSync(join(dataDir, 'tesplay.sqlite'), join(dataDir, 'aperture.sqlite'));

  const { base } = await start(t, dataDir);
  assert.equal(existsSync(join(dataDir, 'aperture.sqlite')), false);
  const status = (cookie) => fetch(`${base}/api/auth/status`, { headers: { cookie } });
  const moved = await status(`aperture_session=${token}`);
  assert.equal((await moved.json()).user.username, 'owner');
  const cookies = moved.headers.getSetCookie();
  assert.ok(cookies.some((value) => value.startsWith(`tesplay_session=${token};`) && /HttpOnly/i.test(value) && /Max-Age=2592000/.test(value)));
  assert.ok(cookies.some((value) => value.startsWith('aperture_session=;')));
  assert.equal((await (await status(`tesplay_session=${token}`)).json()).user.username, 'owner');

  const unknown = await status('aperture_session=not-a-session');
  assert.equal((await unknown.json()).user, null);
  assert.ok(!unknown.headers.getSetCookie().some((value) => value.startsWith('tesplay_session=')));

  const out = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: `aperture_session=${token}`, origin: base }, body: '{}' });
  assert.equal(out.status, 200);
  assert.equal((await (await status(`aperture_session=${token}`)).json()).user, null);
});

test('changes still in the write-ahead log survive, and a database in use is not renamed', (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tesplay-old-wal-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const db = new DatabaseSync(join(dataDir, 'aperture.sqlite'));
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE saved (value TEXT); INSERT INTO saved VALUES ('kept')");
  assert.throws(() => renameOldDatabase(dataDir), /Another TesPlay process/);
  assert.equal(databaseFile(dataDir), join(dataDir, 'aperture.sqlite'));
  db.close();
  assert.equal(renameOldDatabase(dataDir), join(dataDir, 'tesplay.sqlite'));
  const moved = new DatabaseSync(join(dataDir, 'tesplay.sqlite'), { readOnly: true });
  assert.equal(moved.prepare('SELECT value FROM saved').get().value, 'kept');
  moved.close();
});
