'use strict';

/** Persistent bounded undo stack for file-level library operations. */
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');

function createUndoStore({ userData, trashPath }) {
  const file = path.join(userData, 'action-undo.json');
  let stack = [];
  try { if (fs.existsSync(file)) { const raw = JSON.parse(fs.readFileSync(file, 'utf8')); if (Array.isArray(raw)) stack = raw.filter((x) => x && x.type && x.data).slice(-10); } } catch { stack = []; }
  function persist() {
    try {
      fs.mkdirSync(userData, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(stack), 'utf8');
      fs.renameSync(tmp, file);
    } catch { /* undo history is best-effort */ }
  }
  function status() {
    return { count: stack.length, items: stack.map((x) => ({ id: x.id, type: x.type, label: x.label, at: x.at })).reverse() };
  }
  function push(entry) {
    if (!entry || !entry.type || !entry.data) return status();
    stack.push({ id: crypto.randomUUID(), at: Date.now(), type: entry.type, label: entry.label || '', data: entry.data });
    if (stack.length > 10) stack = stack.slice(-10);
    persist();
    return status();
  }
  async function moveBack(from, to, errors) {
    try {
      if (!fs.existsSync(from)) { errors.push(`文件已不存在：${from}`); return false; }
      if (fs.existsSync(to)) { errors.push(`原位置已有同名文件，未覆盖：${to}`); return false; }
      await fsp.mkdir(path.dirname(to), { recursive: true });
      try { await fsp.rename(from, to); }
      catch (err) {
        if (err && err.code === 'EXDEV') { await fsp.copyFile(from, to, fs.constants.COPYFILE_EXCL); await fsp.unlink(from); }
        else throw err;
      }
      return true;
    } catch (err) { errors.push(`${path.basename(from)}：${(err && err.message) || err}`); return false; }
  }
  async function undoLast() {
    const entry = stack[stack.length - 1];
    if (!entry) throw new Error('没有可撤销的操作');
    const errors = []; let movedBack = 0; let trashed = 0;
    if (entry.type === 'organize') {
      const d = entry.data || {};
      for (const pair of d.movedAudio || []) if (await moveBack(pair.to, pair.from, errors)) movedBack += 1;
      for (const pair of d.movedLyrics || []) if (await moveBack(pair.to, pair.from, errors)) movedBack += 1;
      for (const p of [...(d.createdPaths || [])].reverse()) {
        try { if (fs.existsSync(p)) { if (typeof trashPath !== 'function') throw new Error('回收站组件不可用'); await trashPath(p); trashed += 1; } }
        catch (err) { errors.push(`${path.basename(p)}：${(err && err.message) || err}`); }
      }
    } else if (entry.type === 'rename') {
      const d = entry.data || {};
      for (const pair of [...(d.audioPairs || [])].reverse()) if (await moveBack(pair.to, pair.from, errors)) movedBack += 1;
      for (const pair of [...(d.lyricPairs || [])].reverse()) if (await moveBack(pair.to, pair.from, errors)) movedBack += 1;
    } else {
      throw new Error('不支持撤销这种操作');
    }
    stack.pop(); persist();
    return { ok: errors.length === 0, type: entry.type, label: entry.label, movedBack, trashed, errors: errors.slice(0, 30), addedRootId: entry.type === 'organize' ? (entry.data.addedRootId || '') : '' };
  }
  return { push, status, undoLast };
}

module.exports = { createUndoStore };
