const { isUtf8 } = require('node:buffer');
const { once } = require('node:events');
const { createConnection } = require('node:net');

const LOOPBACK = '127.0.0.1';
const MAX_LINE_BYTES = 4096;
const newline = Buffer.from('\n');

function readLines(socket, onLine) {
  let pending = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    let offset = 0;
    while (offset < chunk.length) {
      const delimiter = chunk.indexOf(10, offset);
      const segment = chunk.subarray(offset, delimiter < 0 ? chunk.length : delimiter);
      if (pending.length + segment.length > MAX_LINE_BYTES) {
        socket.destroy(new Error('Incoming message is too long'));
        return;
      }

      const line = pending.length ? Buffer.concat([pending, segment]) : segment;
      if (delimiter < 0) {
        pending = line;
        return;
      }
      if (line.length === 0 || !isUtf8(line)) {
        socket.destroy(new Error('Incoming message must be nonempty UTF-8'));
        return;
      }

      pending = Buffer.alloc(0);
      onLine(line);
      offset = delimiter + 1;
    }
  });
}

function writeLine(socket, line, callback) {
  return socket.write(Buffer.concat([line, newline]), callback);
}

async function listen(server, host = LOOPBACK, port = 0) {
  const ready = once(server, 'listening');
  server.listen(port, host);
  await ready;
  return server.address().port;
}

async function connect(host, port) {
  const socket = createConnection({ host, port, noDelay: true });
  const timeout = setTimeout(() => socket.destroy(new Error('Connection timed out')), 5000);
  try {
    await once(socket, 'connect');
    return socket;
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = { LOOPBACK, MAX_LINE_BYTES, readLines, writeLine, listen, connect };
