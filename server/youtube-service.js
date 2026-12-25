import http from 'node:http';
import { createYouTubeResolver, youtubeOptions } from './youtube.js';
import { createYtDlpUpdater } from './ytdlp-updater.js';
const updater = createYtDlpUpdater();
const resolveYouTube = createYouTubeResolver({ enabled: true, resolverUrl: '', binary: updater.binary, run: updater.run });
const server = http.createServer(async (req, res) => {
  const controller = new AbortController();
  res.once('close', () => { if (!res.writableEnded) controller.abort(); });
  res.setHeader('content-type', 'application/json');
  res.setHeader('cache-control', 'no-store');
  if (req.method === 'GET' && req.url === '/health') { res.end(JSON.stringify({ ok: true, ytDlp: updater.status() })); return; }
  const address = URL.parse(req.url, 'http://resolver');
  const match = address && req.method === 'GET' && /^\/resolve\/([A-Za-z0-9_-]{11})$/.exec(address.pathname);
  if (!match) { res.writeHead(404).end('{"error":"Not found"}'); return; }
  try { res.end(JSON.stringify(await resolveYouTube(match[1], controller.signal, youtubeOptions(Object.fromEntries(address.searchParams))))); }
  catch (error) { if (!controller.signal.aborted) res.writeHead(error.status || 502).end(JSON.stringify({ error: error.message })); }
});
server.listen(4180, '0.0.0.0', () => console.log('TesPlay optional YouTube resolver listening on port 4180'));
updater.start().catch(() => console.log('yt-dlp: automatic updates could not start'));
const stop = () => { updater.stop(); server.close(); server.closeAllConnections(); };
process.once('SIGTERM', stop); process.once('SIGINT', stop);
