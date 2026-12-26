'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_ITEMS = 600;

function createHistoryStore(userData, { onChange } = {}) {
  const file = path.join(userData, 'history.json');
  let items = [];
  try {
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(raw)) items = raw.filter((x) => x && typeof x === 'object');
    }
  } catch {
    items = [];
  }

  let timer = null;
  function notify() {
    if (typeof onChange !== 'function') return;
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      try { onChange(); } catch { /* ignore */ }
    }, 30);
  }

  function persist() {
    try {
      fs.mkdirSync(userData, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(items), 'utf8');
      fs.renameSync(tmp, file);
    } catch { /* ignore storage errors */ }
  }

  function add(entry) {
    const item = {
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      action: 'convert',
      status: 'success',
      title: '',
      artist: '',
      format: '',
      sourcePath: '',
      outputPath: '',
      size: 0,
      elapsedMs: 0,
      error: '',
      warning: '',
      ...entry,
    };
    items.unshift(item);
    if (items.length > MAX_ITEMS) items.length = MAX_ITEMS;
    persist();
    notify();
    return item;
  }

  return {
    list() { return items.map((x) => ({ ...x })); },
    count() { return items.length; },
    add,
    clear() {
      items = [];
      persist();
      notify();
    },
    remove(id) {
      const before = items.length;
      items = items.filter((x) => x.id !== id);
      if (items.length !== before) { persist(); notify(); }
    },
  };
}

module.exports = { createHistoryStore };
