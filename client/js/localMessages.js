/**
 * Keep each record independently so two tabs on the same account do not
 * overwrite each other's queued messages. Accepted server messages can be
 * rebuilt from SQLite. Pending sends and direct messages have a local copy.
 */
export function messageStorage(kind, userId) {
  const prefix = `chat_${kind}_${userId}:`;
  const legacyKey = prefix.slice(0, -1);
  const keyOf = (id) => prefix + id;

  function read(key) {
    try {
      return JSON.parse(localStorage.getItem(key));
    } catch {
      return null;
    }
  }

  function put(message) {
    try {
      localStorage.setItem(keyOf(message.messageId), JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  return {
    put,
    remove(id) {
      localStorage.removeItem(keyOf(id));
    },
    list() {
      const legacy = read(legacyKey);
      const messages = new Map();
      if (Array.isArray(legacy)) {
        let migrated = true;
        for (const message of legacy) {
          if (typeof message?.messageId !== 'string') continue;
          messages.set(message.messageId, message);
          if (!read(keyOf(message.messageId)) && !put(message)) migrated = false;
        }
        if (migrated) localStorage.removeItem(legacyKey);
      }
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key?.startsWith(prefix)) continue;
        const message = read(key);
        if (message?.messageId === key.slice(prefix.length)) messages.set(message.messageId, message);
      }
      return [...messages.values()].sort((a, b) => a.sentAt - b.sentAt);
    },
  };
}
