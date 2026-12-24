import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import test from 'node:test';
import { requestRemote } from '../server/media.js';

test('a provider that switches protocols fails the request instead of leaving it open', { timeout: 5000 }, async () => {
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', () => socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: other\r\n\r\n'));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const original = http.request;
  http.request = (_url, options, callback) => original(`http://127.0.0.1:${server.address().port}/`, { ...options, agent: false, lookup: undefined }, callback);
  try {
    await assert.rejects(requestRemote('http://8.8.4.4/', { signal: AbortSignal.timeout(3000) }), /closed the connection/);
  } finally { http.request = original; server.close(); }
});
