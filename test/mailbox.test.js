'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createMailbox } = require('../server/mailbox');

test('failed fanout rolls back the message and every mailbox entry', () => {
  const mailbox = createMailbox(':memory:');
  const send = {
    senderId: 'alice',
    clientMessageId: 'atomic-send',
    to: { kind: 'group', id: 'team' },
    payload: { kind: 'text', text: 'Hello' },
  };
  const page = { after: 0, limit: 10 };
  try {
    assert.throws(() => mailbox.accept({ ...send, recipientIds: ['bob', null] }),
      /NOT NULL constraint failed/);
    assert.equal(mailbox.findByClientId('alice', 'atomic-send'), null);
    assert.deepEqual(mailbox.list('alice', page).entries, []);
    assert.deepEqual(mailbox.list('bob', page).entries, []);

    const accepted = mailbox.accept({ ...send, recipientIds: ['alice', 'bob', 'bob'] });
    assert.equal(accepted.duplicate, false);
    assert.deepEqual(mailbox.list('alice', page).entries, [accepted.entry]);
    assert.deepEqual(mailbox.list('bob', page).entries, [accepted.entry]);
  } finally {
    mailbox.close();
  }
});
