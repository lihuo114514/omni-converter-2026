'use strict';

/**
 * Event-driven watcher for new encrypted music files in folders the user has
 * already selected for conversion or the local library.
 *
 * - On startup it scans watched roots once and reports files added while the
 *   app was closed.
 * - While running, fs.watch (ReadDirectoryChangesW on Windows) is used; file
 *   events are debounced and coalesced into ONE batch prompt.
 * - No interval polling is used.
 */

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');

const ENCRYPTED_EXTS = new Set(['.ncm']);
const SKIP_DIRS = new Set(['$recycle.bin', 'system volume information', 'node_modules', '.git', '.cache', 'cache']);

async function collectEncrypted(root) {
  const out = [];
  const stack = [root];
  while (stack.length && out.length < 8000) {
    const dir = stack.pop();
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name.toLowerCase())) stack.push(full);
      } else if (entry.isFile() && ENCRYPTED_EXTS.has(path.extname(entry.name).toLowerCase())) {
        out.push(path.resolve(full));
      }
    }
  }
  return out;
}

function createFolderWatcher({ userData, onNewFiles }) {
  const stateFile = path.join(userData, 'watch-folders.json');
  let state = { roots: [], known: [] };
  let started = false;
  let pending = [];
  let debounceTimer = null;
  let scanning = false;
  let scanAgain = false;
  const watchers = new Map(); // lower root -> FSWatcher

  function load() {
    try {
      if (!fs.existsSync(stateFile)) return;
      const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      state.roots = Array.isArray(raw.roots) ? raw.roots.filter((x) => typeof x === 'string').map((x) => path.resolve(x)) : [];
      state.known = Array.isArray(raw.known) ? raw.known.filter((x) => typeof x === 'string').map((x) => path.resolve(x)) : [];
    } catch { state = { roots: [], known: [] }; }
  }
  function persist() {
    try {
      fs.mkdirSync(userData, { recursive: true });
      const tmp = `${stateFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
      fs.renameSync(tmp, stateFile);
    } catch { /* ignore */ }
  }
  function emitPending() {
    if (!pending.length) return;
    let count = pending.length;
    try { if (typeof onNewFiles === 'function') onNewFiles({ count, paths: pending.slice(0, 200) }); } catch { /* ignore */ }
  }
  function isInsideExistingRoot(dir) {
    const lower = dir.toLowerCase();
    return state.roots.find((r) => { const rl = r.toLowerCase(); return lower === rl || lower.startsWith(rl + path.sep); });
  }
  function addWatch(root) {
    const key = root.toLowerCase();
    if (watchers.has(key)) return;
    try {
      const watcher = fs.watch(root, { recursive: true, persistent: false }, () => schedule());
      watcher.on('error', () => { try { watcher.close(); } catch { /* ignore */ } watchers.delete(key); });
      watchers.set(key, watcher);
    } catch { /* root may not exist or recursive watch unsupported */ }
  }
  function ensureWatcherForNewRoot(root) {
    addWatch(root);
  }
  function schedule() {
    if (!started) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => { debounceTimer = null; checkNow(); }, 1200);
  }

  async function scanWatchRoots() {
    const all = new Map();
    for (const root of state.roots) {
      for (const f of await collectEncrypted(root)) all.set(f.toLowerCase(), f);
    }
    return Array.from(all.values());
  }

  async function checkNow() {
    if (!started) return;
    if (scanning) { scanAgain = true; return; }
    scanning = true;
    try {
      const current = await scanWatchRoots();
      const known = new Set(state.known.map((p) => p.toLowerCase()));
      const fresh = [];
      for (const actual of current) {
        const lower = actual.toLowerCase();
        if (!known.has(lower)) { fresh.push(actual); known.add(lower); }
      }
      if (fresh.length) {
        state.known = Array.from(known);
        pending = mergeUniquePaths(pending, fresh);
        persist();
        emitPending();
      }
    } finally {
      scanning = false;
      if (scanAgain) { scanAgain = false; schedule(); }
    }
  }
  async function findActualCase(lowerPath) {
    // `current` stores lowercase identities; recover a readable path by walking
    // the parent directory and matching names case-insensitively. This keeps
    // prompts and conversion paths faithful to the file's real name.
    const dir = path.dirname(lowerPath);
    const base = path.basename(lowerPath);
    try {
      const entries = await fsp.readdir(dir);
      const found = entries.find((e) => e.toLowerCase() === base);
      if (found) return path.join(dir, found);
    } catch { /* ignore */ }
    // Fallback: rebuild from root segment with original casing where possible.
    return lowerPath;
  }
  function mergeUniquePaths(a, b) {
    const seen = new Set(a.map((p) => p.toLowerCase())); const out = [...a];
    for (const p of b) if (!seen.has(p.toLowerCase())) { seen.add(p.toLowerCase()); out.push(p); }
    return out;
  }
  async function baselineNewRoot(root) {
    // Existing files in a newly chosen folder are not "new arrivals". Mark
    // them known so only files added afterwards trigger a prompt.
    try {
      const files = await collectEncrypted(root);
      const known = new Set(state.known.map((p) => p.toLowerCase()));
      let changed = false;
      for (const f of files) { const l = f.toLowerCase(); if (!known.has(l)) { known.add(l); changed = true; } }
      if (changed) { state.known = Array.from(known); persist(); }
    } catch { /* ignore */ }
  }

  async function addRoots(paths, { baseline = true } = {}) {
    let changed = false;
    for (const raw of paths || []) {
      if (typeof raw !== 'string' || !raw.trim()) continue;
      let st; try { st = await fsp.stat(path.resolve(raw)); } catch { continue; }
      const dir = st.isDirectory() ? path.resolve(raw) : path.dirname(path.resolve(raw));
      if (isInsideExistingRoot(dir)) continue;
      // Drop any previously saved child roots covered by this parent.
      state.roots = state.roots.filter((r) => { const rl = r.toLowerCase(); const dl = dir.toLowerCase(); return !rl.startsWith(dl + path.sep); });
      state.roots.push(dir); changed = true;
      if (baseline) await baselineNewRoot(dir);
    }
    if (changed) {
      persist();
      for (const r of state.roots) ensureWatcherForNewRoot(r);
    }
    return state.roots;
  }
  async function syncLibraryRoots(roots) { return addRoots(roots, { baseline: true }); }

  async function start() {
    if (started) return;
    started = true;
    for (const r of state.roots) ensureWatcherForNewRoot(r);
    await checkNow();
  }
  function stop() {
    started = false;
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
    for (const w of watchers.values()) { try { w.close(); } catch { /* ignore */ } }
    watchers.clear();
  }
  function getPending() { return { pending: [...pending], roots: [...state.roots] }; }
  function dismiss(paths) {
    const set = new Set((paths || []).map((p) => path.resolve(String(p)).toLowerCase()));
    if (!set.size) pending = [];
    else pending = pending.filter((p) => !set.has(p.toLowerCase()));
    return { pending: [...pending] };
  }
  async function checkNowExternal() { await checkNow(); return getPending(); }

  load();
  return { start, stop, addRoots, syncLibraryRoots, getPending, dismiss, checkNow: checkNowExternal, _collectEncrypted: collectEncrypted };
}

module.exports = { createFolderWatcher, collectEncrypted, ENCRYPTED_EXTS };
