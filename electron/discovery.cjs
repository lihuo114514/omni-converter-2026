'use strict';

/**
 * Music folder discovery for the Convert page.
 *
 * The "full disk" mode scans fixed drives only and excludes system / program /
 * cache directories. Both modes are deliberately picky: ordinary audio files
 * must pass the music-like heuristic (duration, filename and metadata checks)
 * so short notification sounds, recordings and sound effects do not flood the
 * result list. Valid NetEase .ncm containers always qualify.
 *
 * This module also detects music folders known to a locally installed
 * NetEase CloudMusic client (its local library database). Those paths are
 * offered to the user as shortcuts in the "specified paths" chooser.
 */

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const {
  isSupportedAudio, normalizedExt, formatFromExt, fallbackFromFileName, readAudioMeta,
} = require('./audio-meta.cjs');
const { isMusicLike, sha1 } = (() => {
  const lib = require('./library.cjs');
  return { isMusicLike: lib.isMusicLike, sha1: (s) => crypto.createHash('sha1').update(String(s).toLowerCase()).digest('hex') };
})();

const ALWAYS_SKIP_DIRS = new Set([
  '$recycle.bin', 'system volume information', 'node_modules', '.git', '.hg', '.svn',
  '__pycache__', 'site-packages', 'dist-packages', '.venv', 'venv', 'runtime', 'models',
  'checkpoints', 'datasets', 'weights', 'code cache', 'gpucache', 'temp', 'tmp', 'cache',
  'stems', 'stems_karaoke', 'separated', 'replay-outputs', 'audio-outputs', 'previews',
  'backup', 'backups', '_backup', 'tests', 'test', 'fixtures',
]);
const FULL_SKIP_DIRS = new Set([
  'windows', 'program files', 'program files (x86)', 'programdata', 'recovery', 'perflogs',
  'msocache', 'config.msi', 'windowsapps', 'winsxs', 'appdata', 'application data',
  'local settings', 'intel', 'nvidia', 'amd', 'drivers', 'system32', 'syswow64',
]);
const MAX_DIRS = 260000;
const MAX_CANDIDATES = 14000;

function execFileP(file, args, opts) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 15000, ...opts }, (err, stdout) => {
      if (err) reject(err); else resolve(String(stdout || ''));
    });
  });
}

async function listFixedDrives() {
  try {
    const out = await execFileP('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { $_.DeviceID }",
    ]);
    const drives = out.split(/\r?\n/).map((s) => s.trim()).filter((s) => /^[A-Za-z]:$/.test(s)).map((s) => `${s}\\`);
    if (drives.length) return Array.from(new Set(drives));
  } catch { /* fall back to probing letters */ }
  const drives = [];
  for (let c = 67; c <= 90; c += 1) {
    const root = `${String.fromCharCode(c)}:\\`;
    try { if (fs.existsSync(root)) drives.push(root); } catch { /* ignore */ }
  }
  return drives;
}

function shouldSkipDir(name, scope) {
  const lower = String(name || '').toLowerCase();
  if (ALWAYS_SKIP_DIRS.has(lower)) return true;
  if (scope === 'full' && FULL_SKIP_DIRS.has(lower)) return true;
  if (scope === 'full' && (lower.startsWith('.') || lower.startsWith('_'))) return true;
  if (lower.startsWith('$windows.')) return true;
  return false;
}

function abortError() {
  const e = new Error('已取消');
  e.name = 'AbortError';
  return e;
}

function makeProgress(done, total, current) {
  return { done, total, current: current || '' };
}

async function runDiscovery({ scope = 'full', paths = [], minDurationSec = 60, signal, onProgress }) {
  const started = Date.now();
  const isFull = scope === 'full';
  let roots;
  if (isFull) {
    roots = await listFixedDrives();
  } else {
    roots = (Array.isArray(paths) ? paths : []).filter((p) => typeof p === 'string' && p.trim()).map((p) => p.trim());
  }
  if (!roots.length) throw new Error(isFull ? '没有找到可扫描的固定硬盘' : '请先选择要扫描的文件夹');

  const candidates = [];
  const seenPaths = new Set();
  let dirsScanned = 0;
  let skippedDirs = 0;
  let failures = 0;
  let truncated = false;
  let lastEmit = 0;
  const report = (p, force = false) => {
    const now = Date.now();
    if (!force && now - lastEmit < 90) return;
    lastEmit = now;
    if (onProgress) { try { onProgress(p); } catch { /* ignore */ } }
  };

  const considerFile = async (filePath, st) => {
    if (candidates.length >= MAX_CANDIDATES) { truncated = true; return; }
    if (!isSupportedAudio(filePath) || !st.isFile()) return;
    const ext = normalizedExt(filePath);
    if (ext !== '.ncm' && st.size < 150 * 1024) return;
    const lower = filePath.toLowerCase();
    if (seenPaths.has(lower)) return;
    seenPaths.add(lower);
    candidates.push({ path: filePath, size: st.size, mtimeMs: st.mtimeMs });
  };

  for (const root of roots) {
    if (signal && signal.aborted) throw abortError();
    const resolvedRoot = path.resolve(root);
    let st;
    try { st = await fsp.stat(resolvedRoot); } catch { failures += 1; continue; }
    if (st.isFile()) { await considerFile(resolvedRoot, st); continue; }
    if (!st.isDirectory()) continue;
    const stack = [resolvedRoot];
    while (stack.length) {
      if (signal && signal.aborted) throw abortError();
      if (dirsScanned >= MAX_DIRS) { truncated = true; break; }
      const dir = stack.pop();
      dirsScanned += 1;
      let entries;
      try { entries = await fsp.readdir(dir, { withFileTypes: true }); }
      catch { failures += 1; continue; }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (shouldSkipDir(entry.name, scope)) { skippedDirs += 1; continue; }
          stack.push(full);
        } else if (entry.isFile()) {
          const ext = normalizedExt(entry.name);
          if (!isSupportedAudio(entry.name)) continue;
          try {
            const stFile = await fsp.stat(full);
            await considerFile(full, stFile);
          } catch { failures += 1; }
        }
      }
      report({ phase: 'walking', dirsScanned, candidates: candidates.length, current: dir, roots: roots.length });
      if ((dirsScanned & 15) === 0) await new Promise((r) => setImmediate(r));
    }
    if (truncated) break;
  }
  report({ phase: 'walking', dirsScanned, candidates: candidates.length, current: '', roots: roots.length }, true);

  const songs = [];
  let skippedShort = 0;
  let skippedJunk = 0;
  let skippedError = 0;
  const total = candidates.length;
  for (let i = 0; i < candidates.length; i += 1) {
    if (signal && signal.aborted) throw abortError();
    const c = candidates[i];
    try {
      const meta = readAudioMeta(c.path);
      const ext = normalizedExt(c.path);
      if (meta.format !== 'ncm') {
        const dur = Number(meta.durationMs) || 0;
        if (dur < Math.max(1, Number(minDurationSec) || 60) * 1000) { skippedShort += 1; }
        else if (!isMusicLike(meta, c.path, minDurationSec, { strict: true })) { skippedJunk += 1; }
        else {
          songs.push({
            key: sha1(c.path), path: c.path, fileName: path.basename(c.path), dir: path.dirname(c.path),
            title: meta.title || fallbackFromFileName(path.basename(c.path)).title,
            artist: meta.artist || '', album: meta.album || '',
            durationMs: dur, format: meta.format || formatFromExt(ext),
            innerFormat: '', size: c.size, bitrate: meta.bitrate || 0,
            bitsPerSample: meta.bitsPerSample || null, sampleRate: meta.sampleRate || 0,
          });
        }
      } else if (!isMusicLike(meta, c.path, minDurationSec, { strict: true })) {
        skippedJunk += 1;
      } else {
        songs.push({
          key: sha1(c.path), path: c.path, fileName: path.basename(c.path), dir: path.dirname(c.path),
          title: meta.title || fallbackFromFileName(path.basename(c.path)).title,
          artist: meta.artist || '', album: meta.album || '',
          durationMs: meta.durationMs || 0, format: 'ncm', innerFormat: meta.innerFormat || '',
          size: c.size, bitrate: meta.bitrate || 0, bitsPerSample: null, sampleRate: 0,
        });
      }
    } catch {
      skippedError += 1;
    }
    report({ phase: 'checking', done: i + 1, total, current: path.basename(c.path) });
    if (i === candidates.length - 1) report({ phase: 'checking', done: i + 1, total, current: '' }, true);
    await new Promise((r) => setImmediate(r));
  }
  if (signal && signal.aborted) throw abortError();

  const groups = new Map();
  for (const song of songs) {
    const key = song.dir.toLowerCase();
    if (!groups.has(key)) groups.set(key, { key: sha1(song.dir), path: song.dir, name: path.basename(song.dir) || song.dir, songs: [] });
    groups.get(key).songs.push(song);
  }
  const folders = Array.from(groups.values());
  for (const folder of folders) {
    folder.songs.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'zh-CN') || a.fileName.localeCompare(b.fileName));
  }
  folders.sort((a, b) => a.path.localeCompare(b.path, 'zh-CN', { numeric: true }));
  report({ phase: 'done', done: total, total, current: '' }, true);
  return {
    folders,
    stats: {
      scope, rootsScanned: roots.length, dirsScanned, skippedDirs, candidates: total,
      folders: folders.length, songs: songs.length, skippedShort, skippedJunk, skippedError,
      truncated, failures, elapsedMs: Date.now() - started, minDurationSec,
    },
  };
}

function detectNeteasePathsSync() {
  const localBase = path.join(process.env.LOCALAPPDATA || '', 'Netease', 'CloudMusic');
  const installed = Boolean(localBase && fs.existsSync(localBase));
  if (!installed) return { installed: false, paths: [] };
  const dbPath = path.join(localBase, 'Library', 'library.dat');
  const candidates = new Map();
  const add = (p, flags = {}) => {
    if (typeof p !== 'string') return;
    p = p.trim().replace(/^["']|["']$/g, '');
    if (!p || p.startsWith('<')) return;
    let resolved;
    try { resolved = path.resolve(p); if (!fs.statSync(resolved).isDirectory()) return; } catch { return; }
    const lower = resolved.toLowerCase();
    if (!candidates.has(lower)) candidates.set(lower, { path: resolved, ncmCount: 0, songCount: 0, downloadCount: 0 });
    const c = candidates.get(lower);
    if (flags.ncm) c.ncmCount += flags.ncm;
    if (flags.songs) c.songCount += flags.songs;
    if (flags.download) c.downloadCount += flags.download;
  };
  if (fs.existsSync(dbPath)) {
    let db = null;
    try {
      const { DatabaseSync } = require('node:sqlite');
      db = new DatabaseSync(dbPath, { readOnly: true });
      const rows = db.prepare('SELECT file, dir, parentdir, librarypath FROM track').all();
      const dirCounts = new Map();
      for (const row of rows) {
        const file = typeof row.file === 'string' ? row.file : '';
        if (file && !file.startsWith('<')) {
          const parent = path.dirname(file);
          if (parent && parent !== '.' && parent !== file) {
            const c = dirCounts.get(parent.toLowerCase()) || { path: parent, count: 0, ncm: 0 };
            c.count += 1;
            if (file.toLowerCase().endsWith('.ncm')) c.ncm += 1;
            dirCounts.set(parent.toLowerCase(), c);
          }
        }
        if (row.dir === '<download>' && typeof row.parentdir === 'string') {
          add(row.parentdir, { download: 1, songs: 1 });
        }
      }
      // Include directories actually holding files (most useful: NCM download folder).
      const sortedDirs = Array.from(dirCounts.values()).sort((a, b) => b.ncm - a.ncm || b.count - a.count).slice(0, 14);
      for (const d of sortedDirs) add(d.path, { ncm: d.ncm, songs: d.count });
    } catch { /* sqlite unavailable or DB locked */ }
    finally { if (db) { try { db.close(); } catch { /* ignore */ } } }
  }
  const paths = Array.from(candidates.values())
    .map((c) => ({
      ...c,
      reason: c.ncmCount > 0
        ? `发现 ${c.ncmCount} 首 NCM 文件的目录`
        : c.downloadCount > 0
          ? '网易云本地曲库记录的下载目录'
          : `网易云本地曲库来源（${c.songCount} 首）`,
      recommended: c.ncmCount > 0 || c.downloadCount > 0,
    }))
    .sort((a, b) => (Number(b.recommended) - Number(a.recommended)) || b.ncmCount - a.ncmCount || b.downloadCount - a.downloadCount || b.songCount - a.songCount)
    .slice(0, 8);
  return { installed: true, paths };
}

module.exports = { runDiscovery, listFixedDrives, detectNeteasePathsSync, shouldSkipDir };
