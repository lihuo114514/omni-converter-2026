'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { parseNcmHeader, findLyricPath } = require('./ncm.cjs');

const MAX_FILES = 5000;

function keyFor(filePath) {
  return crypto.createHash('sha1').update(filePath.toLowerCase()).digest('hex');
}

function parseBase(fileName) {
  const base = fileName.replace(/\.ncm$/i, '').trim();
  const idx = base.indexOf(' - ');
  if (idx > 0) return { artist: base.slice(0, idx).trim(), title: base.slice(idx + 3).trim() || base };
  return { artist: '', title: base || '未知歌曲' };
}

async function collectNcmFiles(inputPaths) {
  const files = [];
  const seen = new Set();
  const errors = [];
  let ignoredFiles = 0;
  let truncated = false;

  async function addFile(p) {
    if (files.length >= MAX_FILES) { truncated = true; return; }
    if (!/\.ncm$/i.test(p)) { ignoredFiles += 1; return; }
    const lower = path.resolve(p).toLowerCase();
    if (seen.has(lower)) return;
    seen.add(lower);
    files.push(path.resolve(p));
  }

  async function walk(dir, depth) {
    if (depth > 24 || files.length >= MAX_FILES) return;
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (err) {
      errors.push(`无法读取文件夹 ${path.basename(dir)}：${err.code || err.message}`);
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    for (const entry of entries) {
      if (files.length >= MAX_FILES) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '$RECYCLE.BIN' || entry.name === 'System Volume Information') continue;
        await walk(full, depth + 1);
      } else if (entry.isFile()) {
        if (/\.ncm$/i.test(entry.name)) await addFile(full);
      }
    }
  }

  for (const raw of inputPaths || []) {
    if (typeof raw !== 'string' || !raw) continue;
    let st;
    try { st = await fsp.stat(raw); }
    catch { errors.push(`路径不存在或无法访问：${raw}`); continue; }
    if (st.isDirectory()) await walk(raw, 0);
    else if (st.isFile()) await addFile(raw);
  }
  return { files, errors, ignoredFiles, truncated };
}

/**
 * Discover NCM files (recursively for directories), parse their metadata and
 * cache embedded cover art as small files served to the renderer via a
 * custom protocol. Returns renderer-friendly descriptors.
 */
async function scanPaths({ paths, userData, onProgress, concurrency = 6 }) {
  const collected = await collectNcmFiles(paths);
  const files = collected.files;
  const results = new Array(files.length);
  const coverDir = path.join(userData, 'cover-cache');
  let cursor = 0;
  let done = 0;
  const errors = [...collected.errors];

  async function scanOne(filePath) {
    let st = null;
    try { st = await fsp.stat(filePath); } catch { st = null; }
    const fallback = parseBase(path.basename(filePath));
    const base = {
      key: keyFor(filePath),
      sourcePath: filePath,
      fileName: path.basename(filePath),
      size: st ? st.size : 0,
      mtimeMs: st ? st.mtimeMs : 0,
      title: fallback.title,
      artist: fallback.artist,
      album: '',
      durationMs: 0,
      format: 'unknown',
      bitrate: 0,
      coverPath: '',
      lyricPath: '',
      hasLyric: false,
      missingFields: [],
      error: '',
      warnings: [],
    };
    let lyricPath = null;
    try { lyricPath = findLyricPath(filePath); } catch { /* ignore */ }
    base.lyricPath = lyricPath || '';
    base.hasLyric = Boolean(lyricPath);
    if (!st) {
      base.error = '文件不存在或无法访问';
      return base;
    }
    try {
      const h = parseNcmHeader(filePath);
      base.title = h.title;
      base.artist = h.artist;
      base.album = h.album;
      const missingFields = [];
      if (!h.title) missingFields.push('title');
      if (!h.artist) missingFields.push('artist');
      if (!h.album) missingFields.push('album');
      base.missingFields = missingFields;
      base.durationMs = h.durationMs;
      base.format = h.format;
      base.bitrate = h.bitrate;
      base.warnings = h.warnings || [];
      if (h.cover && h.cover.data && h.cover.data.length) {
        try {
          const hash = crypto.createHash('sha1').update(`${filePath.toLowerCase()}|${st.size}|${st.mtimeMs}`).digest('hex');
          const coverPath = path.join(coverDir, `${hash}${h.cover.ext || '.jpg'}`);
          if (!fs.existsSync(coverPath)) {
            await fsp.mkdir(coverDir, { recursive: true });
            await fsp.writeFile(coverPath, h.cover.data);
          }
          base.coverPath = coverPath;
        } catch { /* cover caching is best effort */ }
      }
    } catch (err) {
      base.error = (err && err.message) || '无法识别此 NCM 文件';
    }
    return base;
  }

  const workers = [];
  for (let w = 0; w < Math.max(1, Math.min(concurrency, files.length)); w += 1) {
    workers.push((async () => {
      for (;;) {
        const i = cursor;
        cursor += 1;
        if (i >= files.length) break;
        results[i] = await scanOne(files[i]);
        done += 1;
        if (onProgress) {
          try { onProgress({ done, total: files.length, current: path.basename(files[i]) }); } catch { /* ignore */ }
        }
      }
    })());
  }
  await Promise.all(workers);
  return {
    items: results.filter(Boolean),
    ignoredFiles: collected.ignoredFiles,
    truncated: collected.truncated,
    errors,
  };
}

module.exports = { scanPaths, collectNcmFiles, parseBase, keyFor };
