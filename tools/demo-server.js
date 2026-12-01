'use strict';

const { randomBytes } = require('node:crypto');
const { launch, manageShutdown } = require('../server');

const users = ['alice', 'bob', 'charlie'];

async function main() {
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
      if (url.pathname !== '/demo/session' || request.method !== 'POST') return false;
      const token = /^Bearer ([A-Za-z0-9_-]+)$/i.exec(request.headers.authorization || '')?.[1];
      if (!sessions.has(token) || expiresAt <= Date.now()) {
        response.writeHead(401).end();
      } else {
        const secure = request.socket.encrypted ? '; Secure' : '';
        response.writeHead(204, {
          'Set-Cookie': `session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor((expiresAt - Date.now()) / 1000)}${secure}`,
        }).end();
      }
      return true;
    },
  };
  const environment = { ...process.env, MESSAGING_DATABASE: process.env.DEMO_DATABASE };
  const { address, scheme, stop } = await launch(services, environment, 'data/demo.sqlite');
  manageShutdown(stop);
  console.log(`Fixture server on ${scheme}://${address.address}:${address.port}`);
  console.log('Temporary fixture sessions for this process:');
  for (const [token, userId] of sessions) console.log(`${userId}: ${token}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
