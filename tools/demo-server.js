'use strict';

const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { launch, manageShutdown } = require('../server');

const users = ['alice', 'bob', 'charlie'];

function serveChatAsset(request, response, { body, type }) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return true;
  }

  const host = request.headers.host ?? '';
  const scheme = request.socket.encrypted ? 'wss' : 'ws';
  const socketSource = /^(?:[a-z\d.-]+|\[[\da-f:]+\])(?::\d{1,5})?$/i.test(host) ? ` ${scheme}://${host}` : '';
  const policy = [
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'",
    `connect-src 'self'${socketSource}`,
    "form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  ].join('; ');
  response.writeHead(200, {
    'Content-Type': type,
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': policy,
  });
  response.end(request.method === 'HEAD' ? undefined : body);
  return true;
}

async function main() {
  const chatAssets = new Map([
    ['/demo/chat', { body: readFileSync(join(__dirname, 'demo-chat.html')), type: 'text/html; charset=utf-8' }],
    ['/demo/chat.js', { body: readFileSync(join(__dirname, 'demo-chat.js')), type: 'text/javascript; charset=utf-8' }],
  ]);
  const sessions = new Map(users.map((userId) => [randomBytes(24).toString('base64url'), userId]));
  const expiresAt = Date.now() + 2 * 60 * 60 * 1000;
  const services = {
    verifySession(token) {
      const userId = sessions.get(token);
      return userId ? { userId, expiresAt } : null;
    },
    userExists: (userId) => users.includes(userId),
    groupMembers: (groupId, senderId) => groupId === 'team' && users.includes(senderId) ? users : null,
    handleApplication(request, response, { url }) {
      const asset = chatAssets.get(url.pathname);
      if (asset) return serveChatAsset(request, response, asset);
      if (url.pathname !== '/demo/session' || request.method !== 'POST') return false;
      const token = /^Bearer ([A-Za-z0-9_-]+)$/i.exec(request.headers.authorization || '')?.[1];
      const userId = sessions.get(token);
      if (!userId || expiresAt <= Date.now()) {
        response.writeHead(401, { 'Cache-Control': 'no-store' }).end();
      } else {
        const secure = request.socket.encrypted ? '; Secure' : '';
        response.writeHead(204, {
          'Cache-Control': 'no-store',
          'X-Demo-User': userId,
          'Set-Cookie': `session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor((expiresAt - Date.now()) / 1000)}${secure}`,
        }).end();
      }
      return true;
    },
  };
  const environment = { ...process.env, MESSAGING_DATABASE: process.env.DEMO_DATABASE };
  const { url, stop } = await launch(services, environment, 'data/demo.sqlite');
  manageShutdown(stop);
  console.log(`Fixture server on ${url}`);
  console.log('Temporary fixture sessions for this process:');
  for (const [token, userId] of sessions) console.log(`${userId}: ${token}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
