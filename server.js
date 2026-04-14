require('dotenv').config();
const http = require('http');
const fs = require('fs');
const path = require('path');
const https = require('https');
const { URL } = require('url');

const PORT = process.env.PORT || 3000;
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.json': 'application/json' };

// Prevent crash on uncaught errors
process.on('uncaughtException', err => {
  console.error('Uncaught:', err.message);
});

function sendJSON(res, status, obj) {
  if (res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer((req, res) => {
  // CORS headers for mobile testing
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  // API proxy
  if (req.method === 'POST' && req.url === '/api/analyze') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      let parsed;
      try { parsed = JSON.parse(body); } catch(e) {
        return sendJSON(res, 400, { error: 'Invalid JSON' });
      }

      const payload = JSON.stringify({
        model: process.env.GEMINI_MODEL,
        messages: parsed.messages,
        max_tokens: 2000,
        temperature: 0.7,
      });

      console.log(`[API] Request received, payload size: ${payload.length} bytes`);

      const apiUrl = new URL(process.env.GEMINI_BASE_URL + '/chat/completions');
      const options = {
        hostname: apiUrl.hostname,
        port: apiUrl.port || 443,
        path: apiUrl.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${process.env.GEMINI_API_KEY}`,
          'Content-Length': Buffer.byteLength(payload),
        },
      };

      let responded = false;

      const proxyReq = https.request(options, proxyRes => {
        let data = '';
        proxyRes.on('data', chunk => data += chunk);
        proxyRes.on('end', () => {
          if (responded) return;
          responded = true;
          console.log(`[API] Response: ${proxyRes.statusCode}, size: ${data.length}`);
          sendJSON(res, proxyRes.statusCode, JSON.parse(data));
        });
      });

      proxyReq.on('error', err => {
        if (responded) return;
        responded = true;
        console.error(`[API] Error: ${err.message}`);
        sendJSON(res, 502, { error: err.message });
      });

      proxyReq.setTimeout(120000, () => {
        if (responded) return;
        responded = true;
        proxyReq.destroy();
        console.error('[API] Timeout after 120s');
        sendJSON(res, 504, { error: 'API timeout' });
      });

      proxyReq.write(payload);
      proxyReq.end();
    });
    return;
  }

  // Static files
  let urlPath = req.url.split('?')[0]; // strip query string (cache busting)
  let filePath = path.join(__dirname, urlPath === '/' ? 'index.html' : urlPath);
  const ext = path.extname(filePath);
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
    });
    res.end(data);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  const nets = require('os').networkInterfaces();
  let lanIP = 'localhost';
  for (const iface of Object.values(nets)) {
    for (const cfg of iface) {
      if (cfg.family === 'IPv4' && !cfg.internal) { lanIP = cfg.address; break; }
    }
  }
  console.log(`FrameCoach running:`);
  console.log(`  Local:   http://localhost:${PORT}`);
  console.log(`  Network: http://${lanIP}:${PORT}`);
});
