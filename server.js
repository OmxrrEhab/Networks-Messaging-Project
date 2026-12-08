'use strict';

const { mkdirSync, readFileSync } = require('node:fs');
const { dirname, resolve } = require('node:path');
const { createMailbox } = require('./server/mailbox');
const { createMessagingServer } = require('./server/create-server');

async function launch(services, environment = process.env, defaultDatabase = 'data/messages.sqlite') {
  const { verifySession, userExists, groupMembers, handleApplication, close } = services;
  let mailbox;
  let server;
  let stopping;

  function stop() {
    stopping ??= (async () => {
      try {
        await server?.stop();
      } finally {
        try {
          mailbox?.close();
        } finally {
          await close?.();
        }
      }
    })();
    return stopping;
  }

  try {
    if (typeof verifySession !== 'function' || typeof userExists !== 'function') {
      throw new Error('Messaging services must provide verifySession and userExists functions');
    }
    const host = environment.HOST || '127.0.0.1';
    const port = Number(environment.PORT ?? 3000);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be between 0 and 65535');

    const database = environment.MESSAGING_DATABASE || defaultDatabase;
    if (database !== ':memory:') mkdirSync(dirname(resolve(database)), { recursive: true });
    const certificate = environment.TLS_CERT;
    const key = environment.TLS_KEY;
    if (Boolean(certificate) !== Boolean(key)) throw new Error('Set both TLS_CERT and TLS_KEY to enable HTTPS');
    const tls = certificate && { cert: readFileSync(certificate), key: readFileSync(key) };
    mailbox = createMailbox(database);
    server = createMessagingServer({
      mailbox, verifySession, userExists, groupMembers, handleApplication, host, port, tls,
      trustedOrigin: environment.TRUSTED_ORIGIN,
      onError: (error) => console.error('Messaging error', error.code || error.name),
    });
    const address = await server.start();
    const scheme = tls ? 'https' : 'http';
    const urlHost = address.family === 'IPv6' ? `[${address.address}]` : address.address;
    const url = `${scheme}://${urlHost}:${address.port}`;
    return { address, scheme, url, stop };
  } catch (error) {
    try {
      await stop();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], error.message, { cause: error });
    }
    throw error;
  }
}

function manageShutdown(stop) {
  function shutDown() {
    void stop().catch((error) => {
      console.error('Shutdown error', error.code || error.name);
      process.exitCode = 1;
    });
  }
  process.once('SIGINT', shutDown);
  process.once('SIGTERM', shutDown);
}

async function main() {
  const modulePath = process.env.MESSAGING_SERVICES;
  if (!modulePath) {
    throw new Error('Set MESSAGING_SERVICES to the team adapter path or run npm run demo');
  }
  const services = require(resolve(modulePath));
  const { url, stop } = await launch(services);
  manageShutdown(stop);
  console.log(`Messaging server listening on ${url}`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { launch, manageShutdown };
