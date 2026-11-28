'use strict';
// infra/api-proxy.js - the only door from the public tunnel into Floci.
// Usage: node infra/api-proxy.js <rest-api-id>        (listens on 127.0.0.1:8082)
//        cloudflared tunnel --url http://localhost:8082
// Floci accepts any credentials, so exposing port 4566 directly would let anyone call Secrets Manager,
// S3, IAM or Lambda. This proxy forwards ONLY:
//   - the REST API stage:            /restapis/<id>/prod/_user_request_/...
//   - presigned CSV upload (PUT):    /em-guest-imports/imports/...   with X-Amz-Signature
//   - presigned report download:     /em-reports/reports/...         with X-Amz-Signature
// Everything else gets 403 and is logged (path only, no query string, no headers).
const http = require('http');

const API_ID = process.argv[2] || process.env.API_ID;
if (!API_ID || !/^[a-z0-9]+$/i.test(API_ID)) {
  console.error('Usage: node infra/api-proxy.js <rest-api-id>   (the id printed by 11-api-gateway.sh)');
  process.exit(1);
}
const PORT = Number(process.env.API_PROXY_PORT || 8082);
const FLOCI = { host: '127.0.0.1', port: 4566 };
const API_PREFIX = `/restapis/${API_ID}/prod/_user_request_/`;

function allowed(method, url) {
  const u = new URL(url, 'http://x');
  const p = decodeURIComponent(u.pathname);
  if (p.includes('..')) return false;
  if (p.startsWith(API_PREFIX)) return ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS', 'HEAD'].includes(method);
  const signed = u.searchParams.has('X-Amz-Signature');
  if (p.startsWith('/em-guest-imports/imports/')) return (method === 'PUT' && signed) || method === 'OPTIONS';
  if (p.startsWith('/em-reports/reports/')) return (method === 'GET' || method === 'HEAD') && signed;
  return false;
}

http.createServer((req, res) => {
  if (!allowed(req.method, req.url)) {
    console.log(JSON.stringify({ time: new Date().toISOString(), msg: 'blocked', method: req.method, path: req.url.split('?')[0].slice(0, 200) }));
    res.writeHead(403, { 'Content-Type': 'application/json' });
    return res.end('{"error":{"code":"FORBIDDEN","message":"Not available through the public link."}}');
  }
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) {
    const key = k.toLowerCase();
    if (key === 'host' || key === 'forwarded' || key.startsWith('cf-')) continue;
    headers[k] = v;
  }
  headers.host = 'localhost:4566';
  const up = http.request({ ...FLOCI, method: req.method, path: req.url, headers }, (r) => {
    res.writeHead(r.statusCode, r.headers);
    r.pipe(res);
  });
  up.on('error', () => { res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('Floci is not running'); });
  req.pipe(up);
}).listen(PORT, '127.0.0.1', () => {
  console.log(`API proxy on http://localhost:${PORT} -> Floci, only ${API_PREFIX}* and presigned S3 links`);
});
