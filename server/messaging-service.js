'use strict';

const { ProtocolError, validateId } = require('./protocol');

function createMessagingService({
  mailbox, userExists, groupMembers, metrics, notify,
}) {
  function conflict() {
    return new ProtocolError(409, 'id_conflict', 'Message identifier already used with different content');
  }

  function receipt(entry, duplicate) {
    return {
      messageId: entry.message.id,
      sequence: entry.sequence,
      acceptedAt: entry.message.acceptedAt,
      duplicate,
    };
  }

  async function send(senderId, command, transport, checkSession) {
    const { clientMessageId, to, payload } = command;
    const existing = mailbox.findByClientId(senderId, clientMessageId);
    if (existing) {
      const stored = existing.entry.message;
      if (JSON.stringify(stored.to) !== JSON.stringify(to) ||
          JSON.stringify(stored.payload) !== JSON.stringify(payload)) {
        throw conflict();
      }
      metrics.recordSend(transport, true);
      return receipt(existing.entry, true);
    }

    let recipientIds;
    if (to.kind === 'group') {
      const members = await groupMembers(to.id, senderId);
      if (Array.isArray(members) && members.includes(senderId)) {
        recipientIds = Array.from(members, (id) => validateId(id, 'group member'));
      }
    } else if (await userExists(to.id) === true) {
      recipientIds = [to.id];
    }
    await checkSession();
    if (!recipientIds) {
      const target = to.kind === 'group' ? 'Group' : 'User';
      throw new ProtocolError(404, 'not_found', `${target} unavailable`);
    }

    let result;
    try {
      result = mailbox.accept({ senderId, clientMessageId, to, payload, recipientIds });
    } catch (error) {
      if (error.code === 'id_conflict') throw conflict();
      throw error;
    }
    const { entry, duplicate } = result;
    metrics.recordSend(transport, duplicate);
    if (!duplicate) notify(new Set([senderId, ...recipientIds]));
    return receipt(entry, duplicate);
  }

  function acknowledge(userId, messageId) {
    const result = mailbox.ack(userId, messageId);
    if (!result) throw new ProtocolError(404, 'not_found', 'Message unavailable');
    metrics.recordAcknowledgement();
    return result;
  }

  function history(userId, page) {
    return mailbox.list(userId, page);
  }

  return { send, acknowledge, history };
}

module.exports = { createMessagingService };
