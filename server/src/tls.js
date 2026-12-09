/**
 * tls.js — a self-signed HTTPS certificate for the LAN.
 *
 * Why: phone browsers only allow the microphone (voice messages) on https://
 * pages (or on localhost). Our phones open the laptop's IP, so we also serve
 * https://<laptop-ip>:3443.
 *
 * Nobody "signed" this certificate, so each phone shows a one-time warning
 * ("Your connection is not private" → Advanced → Proceed). The connection is
 * still encrypted (TLS); the browser just can't verify who the laptop is.
 *
 * The certificate is saved in data/tls/ and only re-made when it is missing,
 * about to expire, or the laptop's IP addresses changed (new Wi-Fi / hotspot).
 */

const fs = require('fs');
const path = require('path');
const selfsigned = require('selfsigned');

const VALID_DAYS = 365;

/** Returns { key, cert, created } for the given LAN IPs (plus localhost). */
async function getCertificate(ips) {
  const directory = process.env.TLS_DIR || path.join(__dirname, '..', 'data', 'tls');
  const keyFile = path.join(directory, 'key.pem');
  const certFile = path.join(directory, 'cert.pem');
  const metaFile = path.join(directory, 'meta.json');
  const wanted = [...new Set(['127.0.0.1', ...ips])].sort();
  try {
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    const stillValid = meta.notAfter - Date.now() > 7 * 86400000;
    const coversIps = wanted.every((ip) => meta.ips.includes(ip));
    if (stillValid && coversIps) {
      return { key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile), created: false };
    }
  } catch { /* no certificate yet → make one */ }

  const notBefore = new Date(Date.now() - 86400000); // a day back: phone clocks may be a little behind
  const notAfter = new Date(notBefore.getTime() + VALID_DAYS * 86400000);
  const pems = await selfsigned.generate([{ name: 'commonName', value: 'LAN Chat' }], {
    keyType: 'ec',
    algorithm: 'sha256',
    notBeforeDate: notBefore,
    notAfterDate: notAfter,
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
      {
        name: 'subjectAltName',
        altNames: [{ type: 2, value: 'localhost' }, ...wanted.map((ip) => ({ type: 7, ip }))],
      },
    ],
  });

  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.writeFileSync(keyFile, pems.private, { mode: 0o600 });
  fs.writeFileSync(certFile, pems.cert);
  fs.writeFileSync(metaFile, JSON.stringify({ ips: wanted, notAfter: notAfter.getTime(), fingerprint: pems.fingerprint }));
  return { key: pems.private, cert: pems.cert, created: true };
}

module.exports = { getCertificate };
