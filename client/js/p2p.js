/**
 * p2p.js — Additional feature: peer-to-peer messaging (WebRTC data channels).
 *
 * Normal mode:  phone A ──► server ──► phone B   (client–server)
 * P2P mode:     phone A ─────────────► phone B   (direct, over the Wi-Fi)
 *
 * The server is only used for the "introduction" (signaling): the two
 * phones swap an offer, an answer and their network addresses (ICE
 * candidates) through it. After that, every chat message goes DIRECTLY
 * between the phones on a WebRTC data channel (SCTP over DTLS over UDP,
 * reliable + ordered, encrypted by WebRTC itself). The server never sees it.
 *
 * Only for PRIVATE chats, and only when BOTH phones turned P2P on.
 * If the direct link is unavailable, the sender's outbox retries through the server.
 *
 * Frames on the data channel (JSON):
 *   { type:'message', payload:{...message} }   → the peer answers { type:'ack', messageId }
 *   { type:'receipt', status:'read', conversationId, messageIds }
 *
 * Signaling frames through the server:
 *   phone → server : { type:'signal', to:userId, data }
 *   server → phone : { type:'signal', from:userId, data }
 *   data.kind = 'offer' | 'answer' | 'candidate' | 'bye', data.sid = session id
 */

const ENABLED_KEY = 'chat_p2p_enabled';
const CONNECT_TIMEOUT_MS = 15000;
const ACK_TIMEOUT_MS = 3000;

// LAN only: the phones are on the same Wi-Fi, so their local addresses are
// enough. No STUN/TURN servers (and no internet) needed.
const RTC_CONFIG = { iceServers: [] };

export const isSupported = () => typeof RTCPeerConnection !== 'undefined';

export function isEnabled() {
  return isSupported() && localStorage.getItem(ENABLED_KEY) === '1';
}

export function setEnabled(on) {
  localStorage.setItem(ENABLED_KEY, on ? '1' : '0');
  if (!on) closeAll();
}

/* ---------------- wiring (set by messaging.js) ---------------- */

let me = null;
let hooks = {
  sendSignal: () => Promise.reject(new Error('not connected')),
  onFrame: () => {},           // (fromUserId, frame) a message/receipt arrived on a channel
  onStateChange: () => {},     // (userId, 'connecting' | 'open' | null)
};

export function init(myUserId, newHooks) {
  closeAll();
  me = myUserId;
  hooks = { ...hooks, ...newHooks };
}

/* ---------------- peers ---------------- */

/** userId → { pc, channel, sid, initiator, queued:[candidates], timer } */
const peers = new Map();
const waitingAcks = new Map(); // messageId → { resolve, reject, timer }

export function stateOf(userId) {
  const peer = peers.get(userId);
  if (!peer) return null;
  return peer.channel?.readyState === 'open' ? 'open' : 'connecting';
}

export const isOpen = (userId) => stateOf(userId) === 'open';

const newSid = () => Math.random().toString(36).slice(2, 10);

function createPeer(userId, sid, initiator) {
  const pc = new RTCPeerConnection(RTC_CONFIG);
  const peer = { pc, channel: null, sid, initiator, queued: [], localCandidates: [], announced: false, timer: null };
  peers.set(userId, peer);

  pc.onicecandidate = (e) => {
    if (!e.candidate || peers.get(userId) !== peer) return;
    const candidate = e.candidate.toJSON();
    if (peer.announced) signal(userId, { kind: 'candidate', sid, candidate }).catch(() => {});
    else peer.localCandidates.push(candidate);
  };
  pc.onconnectionstatechange = () => {
    if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) closePeer(userId, peer, false);
  };
  // Give up if the direct link doesn't come up (e.g. phones can't reach each other).
  peer.timer = setTimeout(() => {
    if (!isOpen(userId)) closePeer(userId, peer, true);
  }, CONNECT_TIMEOUT_MS);

  hooks.onStateChange(userId, 'connecting');
  return peer;
}

function setupChannel(userId, peer, channel) {
  peer.channel = channel;
  channel.onopen = () => {
    if (peers.get(userId) !== peer) return;
    clearTimeout(peer.timer);
    hooks.onStateChange(userId, 'open');
  };
  channel.onclose = () => closePeer(userId, peer, false);
  channel.onmessage = (e) => {
    if (peers.get(userId) !== peer || typeof e.data !== 'string') return;
    let frame;
    try {
      frame = JSON.parse(e.data);
    } catch {
      return;
    }
    if (!frame || typeof frame !== 'object') return;
    if (frame.type === 'ack') {
      const waiting = waitingAcks.get(frame.messageId);
      if (waiting?.peer === peer) {
        clearTimeout(waiting.timer);
        waitingAcks.delete(frame.messageId);
        waiting.resolve(frame);
      }
      return;
    }
    if (hooks.onFrame(userId, frame) && frame.type === 'message') {
      sendFrame(userId, { type: 'ack', messageId: frame.payload.messageId });
    }
  };
}

/** Start a direct connection to userId (we make the offer). */
export async function connect(userId) {
  if (!isEnabled() || !me || peers.has(userId)) return;
  const sid = newSid();
  let peer;
  try {
    peer = createPeer(userId, sid, true);
    setupChannel(userId, peer, peer.pc.createDataChannel('chat', { ordered: true }));
    await peer.pc.setLocalDescription(await peer.pc.createOffer());
    await announce(userId, peer, 'offer');
  } catch (err) {
    console.warn('[p2p] offer failed:', err);
    if (peer) closePeer(userId, peer, false);
  }
}

/** A signaling frame from the server: { from, data }. */
export async function handleSignal({ from, data }) {
  if (!data || !from || from === me || typeof data.sid !== 'string' || data.sid.length > 100) return;
  try {
    if (data.kind === 'offer') return await onOffer(from, data);
    const peer = peers.get(from);
    if (!peer || peer.sid !== data.sid) return; // an old / other session
    if (data.kind === 'answer' && peer.pc.signalingState === 'have-local-offer') {
      await peer.pc.setRemoteDescription(data.sdp);
      await flushCandidates(peer);
    } else if (data.kind === 'candidate') {
      if (!data.candidate || typeof data.candidate !== 'object') return;
      if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(data.candidate);
      else if (peer.queued.length < 100) peer.queued.push(data.candidate);
    } else if (data.kind === 'bye') {
      close(from, false);
    }
  } catch (err) {
    console.warn('[p2p] signaling error:', err);
  }
}

async function onOffer(from, data) {
  if (!isEnabled()) return signal(from, { kind: 'bye', sid: data.sid }); // P2P is off here → they fall back
  const existing = peers.get(from);
  if (existing) {
    // Both phones called each other at the same moment ("glare"):
    // the smaller userId keeps its own offer, the other one answers.
    if (existing.initiator && !isOpen(from) && me < from) return;
    close(from, false);
  }
  const peer = createPeer(from, data.sid, false);
  try {
    peer.pc.ondatachannel = (e) => setupChannel(from, peer, e.channel);
    await peer.pc.setRemoteDescription(data.sdp);
    await flushCandidates(peer);
    await peer.pc.setLocalDescription(await peer.pc.createAnswer());
    await announce(from, peer, 'answer');
  } catch (err) {
    closePeer(from, peer, true);
    throw err;
  }
}

async function announce(userId, peer, kind) {
  if (peers.get(userId) !== peer) return;
  const { sid } = peer;
  await signal(userId, { kind, sid, sdp: peer.pc.localDescription.toJSON() });
  if (peers.get(userId) !== peer) return;
  peer.announced = true;
  for (const candidate of peer.localCandidates.splice(0)) {
    signal(userId, { kind: 'candidate', sid, candidate }).catch(() => {});
  }
}

async function flushCandidates(peer) {
  for (const c of peer.queued.splice(0)) await peer.pc.addIceCandidate(c).catch(() => {});
}

function signal(to, data) {
  return hooks.sendSignal({ type: 'signal', to, data });
}

/* ---------------- sending ---------------- */

/** Send a chat message directly. Resolves when the OTHER PHONE acks it. */
export function sendMessage(userId, payload) {
  const peer = peers.get(userId);
  if (peer?.channel?.readyState !== 'open') return Promise.reject(new Error('P2P link not open'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waitingAcks.delete(payload.messageId);
      reject(new Error('No P2P ack (timeout)'));
    }, ACK_TIMEOUT_MS);
    waitingAcks.set(payload.messageId, { peer, resolve, reject, timer });
    if (!sendFrame(userId, { type: 'message', payload })) {
      clearTimeout(timer);
      waitingAcks.delete(payload.messageId);
      reject(new Error('Could not send on the P2P link'));
    }
  });
}

/** Fire-and-forget frame (e.g. a read receipt). Returns false if the link is down. */
export function sendFrame(userId, frame) {
  const channel = peers.get(userId)?.channel;
  if (channel?.readyState !== 'open') return false;
  try {
    channel.send(JSON.stringify(frame));
    return true;
  } catch {
    return false;
  }
}

/* ---------------- closing ---------------- */

export function close(userId, sayBye = true) {
  const peer = peers.get(userId);
  if (peer) closePeer(userId, peer, sayBye);
}

/**
 * Close ONE specific connection. Events of an old connection (e.g. the one we
 * dropped when both phones called each other at once) must not close its
 * replacement, so we only act if `peer` is still the current one.
 */
function closePeer(userId, peer, sayBye) {
  if (peers.get(userId) !== peer) return;
  peers.delete(userId);
  clearTimeout(peer.timer);
  for (const [id, waiting] of waitingAcks) {
    if (waiting.peer !== peer) continue;
    clearTimeout(waiting.timer);
    waitingAcks.delete(id);
    waiting.reject(new Error('P2P link closed'));
  }
  if (sayBye) signal(userId, { kind: 'bye', sid: peer.sid }).catch(() => {});
  peer.channel?.close();
  peer.pc.close();
  hooks.onStateChange(userId, null);
}

export function closeAll() {
  for (const userId of [...peers.keys()]) close(userId);
}
