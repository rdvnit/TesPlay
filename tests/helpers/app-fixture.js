import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../server/index.js';

export async function appFixture(t, upstream, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'tesplay-app-'));
  const calls = [];
  const remoteData = async (input, opts = {}) => {
    const url = new URL(input);
    calls.push({ url, method: opts.method || 'GET', headers: opts.headers || {}, body: opts.body ? JSON.parse(opts.body) : undefined });
    const value = await upstream(url, opts);
    return opts.text ? (typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value)) : structuredClone(value);
  };
  const instance = await createApp({ dataDir, quiet: true, providerDependencies: { remoteData, ...options.dependencies } });
  const resources = [];
  const register = instance.ctx.media.register;
  instance.ctx.media.register = (req, c, value) => { resources.push(value); return register(req, c, value); };
  const owner = instance.store.createOwner({ name: 'Owner', username: 'owner', email: 'owner@example.test', passwordHash: 'fixture' });
  const ownerToken = 'fixture-owner-token-000000000000000000';
  instance.store.createSession(owner.id, ownerToken);
  const server = instance.app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = async (path, body, method = body ? 'POST' : 'GET', token = ownerToken) => {
    const response = await fetch(base + '/api' + path, { method, redirect: 'manual',
      headers: { cookie: `aperture_session=${token}`, origin: base, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    const raw = await response.text();
    return { status: response.status, raw, data: response.headers.get('content-type')?.includes('json') ? JSON.parse(raw) : raw };
  };
  const member = (grants, name = 'member') => {
    const user = instance.store.createMember({ name, username: name, email: `${name}@example.test`, passwordHash: 'fixture', grants });
    const token = `fixture-${name}-token-0000000000000000000000`;
    instance.store.createSession(user.id, token);
    return token;
  };
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    instance.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  return { ...instance, owner, calls, resources, request, member, base };
}
