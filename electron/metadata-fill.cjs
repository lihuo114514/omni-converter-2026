'use strict';

/**
 * Helpers for refreshing metadata that is missing on local files, and for
 * applying the extended AI-filled tags (subtitle/date/genre/language).
 */

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { fallbackFromFileName } = require('./audio-meta.cjs');

const AI_FIELDS = ['subtitle', 'releaseDate', 'genre', 'language'];
const FIELD_LABELS = { title: '歌名', artist: '歌手', album: '专辑', subtitle: '副标题', releaseDate: '发行日期', genre: '流派', language: '语言' };
const EDITABLE_TAG_EXTS = new Set(['.flac', '.mp3']);

function normalizeLookup(value) {
  return String(value || '').normalize('NFKC').toLowerCase().replace(/[\s\u3000]+/g, '').replace(/[.,，。!！?？:：;；'"“”‘’`·・\-—–_~～()（）\[\]【】{}《》<>〈〉「」『』\/\\|+&★☆]/g, '');
}

function buildLookupQuery(target) {
  let title = String((target && target.title) || '').trim();
  let artist = String((target && target.artist) || '').trim();
  if (artist === '未知歌手') artist = '';
  const fileName = String((target && target.fileName) || path.basename(String((target && target.path) || '')) || '');
  const stem = fileName.replace(/\.[^.]+$/, '').replace(/^\d{1,3}[.\-_\s]+(?=\D)/, '').trim();
  const missing = new Set(Array.isArray(target && target.missingFields) ? target.missingFields : []);
  if (!title || missing.has('title') || normalizeLookup(title) === normalizeLookup(stem)) {
    const fb = fallbackFromFileName(fileName);
    if (fb.artist && !artist) artist = fb.artist;
    if (fb.title) title = fb.title;
  }
  if (!artist && target && target.artist === '未知歌手') artist = '';
  const query = `${title} ${artist}`.trim();
  return query || title || artist || (target && target.album) || stem;
}

function candidateScore(target, candidate) {
  const titleA = normalizeLookup(target.title || fallbackFromFileName(target.fileName || '').title || '');
  const titleB = normalizeLookup(candidate.name || '');
  let score = 0;
  if (titleA && titleB) {
    if (titleA === titleB) score += 100;
    else if (titleB.includes(titleA) || titleA.includes(titleB)) score += 45;
  }
  let targetArtist = String(target.artist || '').replace(/未知歌手/g, '');
  if (!targetArtist.trim() && target.fileName) targetArtist = fallbackFromFileName(target.fileName).artist || '';
  const artistA = normalizeLookup(targetArtist);
  const artistB = normalizeLookup(candidate.artist || '');
  if (artistA && artistB && (artistB.includes(artistA) || artistA.includes(artistB))) score += 30;
  if (target.album && candidate.album && normalizeLookup(target.album) === normalizeLookup(candidate.album)) score += 10;
  const d = Math.abs((Number(target.durationMs) || 0) - (Number(candidate.durationMs) || 0));
  if (d && target.durationMs && d <= 3000) score += 15;
  return score;
}

async function lookupMissingCandidates(targets, searchFn, { limit = 20, perTarget = 6 } = {}) {
  const out = [];
  const list = (Array.isArray(targets) ? targets : []).slice(0, Math.max(1, limit));
  for (const target of list) {
    const query = buildLookupQuery(target);
    try {
      const res = await searchFn(query, { limit: 12, offset: 0 });
      const seen = new Set();
      const scored = [];
      for (const s of res.songs || []) {
        if (!s || seen.has(s.id)) continue;
        seen.add(s.id);
        scored.push({ ...s, _score: candidateScore(target, s) });
      }
      scored.sort((a, b) => b._score - a._score);
      out.push({
        id: target.id, query, error: '',
        candidates: scored.slice(0, perTarget).map(({ _score, ...s }) => s),
      });
    } catch (err) {
      out.push({ id: target.id, query, error: (err && err.message) || String(err), candidates: [] });
    }
  }
  return out;
}

/**
 * Resolve only the release date from a trustworthy NetEase match. Used by AI
 * completion as the primary date source (the model is only the fallback).
 * Requires an exact-normalised title, a matching artist and a non-conflicting
 * duration; ties between candidates are rejected rather than guessed.
 */
async function lookupReleaseDate(target, searchFn, getDateFn) {
  const query = buildLookupQuery(target);
  if (!query) return null;
  const res = await searchFn(query, { limit: 10, offset: 0 });
  const seen = new Set();
  const scored = [];
  for (const s of (res && res.songs) || []) {
    if (!s || seen.has(s.id)) continue;
    seen.add(s.id);
    scored.push({ song: s, score: candidateScore(target, s) });
  }
  scored.sort((a, b) => b.score - a.score);
  const top = scored[0];
  if (!top || top.score < 130) return null;
  if (scored[1] && scored[1].score === top.score) return null;
  if (target.durationMs && top.song.durationMs && Math.abs(Number(target.durationMs) - Number(top.song.durationMs)) > 15000) return null;
  const r = await getDateFn(top.song.id, top.song.albumId || 0);
  if (!r || !r.date) return null;
  return {
    date: String(r.date), publishTime: r.publishTime || 0, source: r.source || 'netease',
    songId: top.song.id, albumId: top.song.albumId || 0, candidateName: top.song.name || '',
    candidateArtist: top.song.artist || '', score: top.score,
  };
}

async function fetchCover(url, { timeoutMs = 15000, maxBytes = 15 * 1024 * 1024 } = {}) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null;
  const target = url.replace(/^http:\/\//i, 'https://');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(target, { signal: controller.signal, redirect: 'follow' });
    if (!res.ok) throw new Error(`封面下载失败 HTTP ${res.status}`);
    const mime = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!/^image\//.test(mime)) throw new Error('封面地址返回的不是图片');
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) throw new Error('封面图片为空');
    if (buf.length > maxBytes) throw new Error('封面图片过大');
    return { data: buf, mime };
  } finally { clearTimeout(timer); }
}

function makeTagBackupStore(userData) {
  const file = path.join(userData, 'tag-undo.json');
  function load() {
    try { if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* ignore */ }
    return null;
  }
  function save(entries) {
    try {
      fs.mkdirSync(userData, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ at: Date.now(), entries }, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    } catch { /* undo backup must not break tagging */ }
  }
  function clear() { try { fs.rmSync(file, { force: true }); } catch { /* ignore */ } }
  return { load, save, clear };
}

function fieldsForTagWrite(fields) {
  const out = {};
  if (fields.title !== undefined) out.title = String(fields.title).slice(0, 300);
  if (fields.artist !== undefined) out.artist = String(fields.artist).slice(0, 300);
  if (fields.album !== undefined) out.album = String(fields.album).slice(0, 300);
  if (fields.subtitle !== undefined) out.subtitle = String(fields.subtitle || '').slice(0, 180);
  if (fields.date !== undefined) out.date = String(fields.date || '').slice(0, 40);
  if (fields.releaseDate !== undefined && fields.date === undefined) out.date = String(fields.releaseDate || '').slice(0, 40);
  if (fields.genre !== undefined) out.genre = String(fields.genre || '').slice(0, 120);
  if (fields.language !== undefined) out.language = String(fields.language || '').slice(0, 80);
  if (fields.cover) out.cover = fields.cover;
  return out;
}

function isEditableTagFile(filePath, format) {
  if (!EDITABLE_TAG_EXTS.has(path.extname(String(filePath || '')).toLowerCase())) return false;
  // A mislabeled M4A named .mp3 is sniffed as m4a; never hand it to the
  // MP3 tag writer just because the last filename extension says .mp3.
  if (format !== undefined && format !== null) return ['flac', 'mp3'].includes(String(format).toLowerCase());
  return true;
}

function backupFieldsFromTrack(track) {
  return {
    title: track.title || '', subtitle: track.subtitle || '',
    releaseDate: track.releaseDate || '', genre: track.genre || '', language: track.language || '',
  };
}

/** Fields we actually need to request for a library track. */
function missingCompletionNeed(track) {
  const need = [];
  if (!String(track.subtitle || '').trim()) need.push('subtitle');
  if (!String(track.releaseDate || '').trim()) need.push('releaseDate');
  if (!String(track.genre || '').trim()) need.push('genre');
  if (!String(track.language || '').trim()) need.push('language');
  return need;
}

module.exports = {
  AI_FIELDS, FIELD_LABELS, EDITABLE_TAG_EXTS,
  buildLookupQuery, candidateScore, lookupMissingCandidates, fetchCover,
  makeTagBackupStore, fieldsForTagWrite, isEditableTagFile, backupFieldsFromTrack, missingCompletionNeed, lookupReleaseDate,
};
