const { createServer, isIPv4 } = require('node:net');
const { createInterface } = require('node:readline');
const { LOOPBACK, MAX_LINE_BYTES, readLines, writeLine, listen, connect } = require('./tcp-lines');

function openPeer({ mode, host, port, allowedPeer }) {
  const minimumPort = mode === 'listen' ? 0 : 1;
  if (!['listen', 'connect'].includes(mode) || !isIPv4(host) || host === '0.0.0.0' ||
      !Number.isInteger(port) || port < minimumPort || port > 65535 || !isIPv4(allowedPeer)) {
    throw new Error('Usage: node tools/variants/peer.js <listen|connect> [IPv4] [port] [allowed-peer-IPv4]');
  }

  if (mode === 'connect') return connect(host, port);

  const server = createServer();
  return new Promise((resolve, reject) => {
    let accepted = false;
    const terminate = () => {
      server.close();
      reject(new Error('Listener stopped'));
    };
    process.once('SIGINT', terminate);
    server.once('error', (error) => {
      process.removeListener('SIGINT', terminate);
      reject(error);
    });
    server.on('connection', (socket) => {
      if (accepted || socket.remoteAddress !== allowedPeer) {
        socket.destroy();
        return;
      }
      accepted = true;
      process.removeListener('SIGINT', terminate);
      server.close();
      socket.setNoDelay(true);
      resolve(socket);
    });

    listen(server, host, port)
      .then((boundPort) => console.log(`Listening on ${host}:${boundPort} for ${allowedPeer}`))
      .catch(reject);
  });
}

async function main() {
  const [mode, host = LOOPBACK, portArg = '4200', allowedPeer = LOOPBACK] = process.argv.slice(2);
  const socket = await openPeer({ mode, host, port: Number(portArg), allowedPeer });
  const input = createInterface({ input: process.stdin });
  console.log('Direct connection established. Type a message and press Enter. Ctrl+C exits.');

  readLines(socket, (line) => console.log(`Peer ${JSON.stringify(line.toString('utf8'))}`));
  socket.on('error', (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  socket.on('close', () => input.close());
  input.on('SIGINT', () => input.close());
  input.on('close', () => socket.end());
  input.on('line', (line) => {
    const payload = Buffer.from(line);
    if (payload.length === 0 || payload.length > MAX_LINE_BYTES) {
      console.error(`Enter a message between 1 and ${MAX_LINE_BYTES} UTF-8 bytes.`);
      return;
    }
    if (!socket.destroyed && !writeLine(socket, payload)) {
      input.pause();
      socket.once('drain', () => input.resume());
    }
  });
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
