'use strict';

const { randomUUID } = require('node:crypto');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { requestJson } = require('../test/fixtures');

async function openLiveCase({ users, lanes, groups }) {
  const directory = await mkdtemp(join(tmpdir(), 'networks-benchmark-'));
  Object.assign(process.env, {
    HOST: '127.0.0.1', PORT: '0', HTTPS_PORT: 'off', DB_FILE: join(directory, 'chat.db'), QUIET: '1',
  });
  delete process.env.TLS_CERT;
  delete process.env.TLS_KEY;
  let running;

  async function stop() {
    try {
      await running?.stop();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  try {
    running = await require('../server/src/server').start();
    const baseUrl = `http://127.0.0.1:${running.address.port}`;
    const password = randomUUID();

    async function post(path, status, body, token) {
      const result = await requestJson(baseUrl, path, { method: 'POST', token, body });
      if (result.status !== status) throw new Error(`${path} returned HTTP ${result.status}: ${result.data.error}`);
      return result.data;
    }

    const accounts = new Map();
    for (const [index, name] of users.entries()) {
      const account = await post('/api/register', 201, { username: `bench${index}`, password });
      accounts.set(name, account);
    }
    const conversations = new Map();
    for (const { sender, receivers, groupId } of lanes) {
      const { token } = accounts.get(sender);
      if (Object.hasOwn(groups, groupId)) {
        const group = await post('/api/groups', 201, {
          name: groupId, memberIds: receivers.map(name => accounts.get(name).user.id),
        }, token);
        conversations.set(groupId, group.id);
      } else {
        for (const receiver of receivers) {
          const conversation = await post('/api/conversations/private', 200, {
            userId: accounts.get(receiver).user.id,
          }, token);
          conversations.set(receiver, conversation.id);
        }
      }
    }
    return {
      baseUrl,
      live: true,
      token: name => accounts.get(name).token,
      conversation: id => conversations.get(id),
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

module.exports = { openLiveCase };
