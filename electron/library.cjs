'use strict';

/**
 * Local music library.
 *
 * Roots come from folders added on the Convert page and from confirmed
 * one-click discovery results; individual selected songs can also be added as
 * manual files. The library powers:
 *   - "already owned / suspected" badges in NetEase lists
 *   - the Song Management page (organise by artist/album, batch rename)
 *   - duplicate detection (byte-identical and suspected same song)
 *
 * Everything is stored locally in <userData>/local-library.json.
 */

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const {
  isSupportedAudio, normalizedExt, formatFromExt, fallbackFromFileName, readAudioMeta,
} = require('./audio-meta.cjs');

const LYRICS_NOT_A_FILE = new Set();
const FORMAT_PRIORITY = ['ncm', 'flac', 'wav', 'ape', 'aiff', 'm4a', 'aac', 'ogg', 'opus', 'wma', 'mp3'];
const ORGANIZE_MODES = ['artist', 'album', 'artist-album'];
const SKIP_DIR_NAMES = new Set([
  '$recycle.bin', 'system volume information', 'node_modules', '.git', '.hg', '.svn',
  '__pycache__', 'site-packages', 'dist-packages', 'code cache', 'gpucache', 'cache',
  '.cache', '.venv', 'venv', 'recovery', 'perflogs',
]);

// ---------------------------------------------------------------------------
// Pure matching helpers
// ---------------------------------------------------------------------------

function sha1(text) {
  return crypto.createHash('sha1').update(String(text).toLowerCase()).digest('hex');
}

function normalizeText(value) {
  return String(value === null || value === undefined ? '' : value)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[.,，。!！?？:：;；'"“”‘’`·・\-—–_~～()（）\[\]【】{}《》<>〈〉「」『』\/\\|+&★☆]/g, '');
}

const ARTIST_SPLIT = /\s*(?:\/|,|，|、|;|；|&|＆|\+|\|)\s*|\s+(?:feat\.?|ft\.?|featuring|with|×)\s+/i;
// For folder organisation, do not split "&" / "+" / "with" / "×" yet: those
// may be part of a band name (Simon & Garfunkel, Earth with Fire). Only clear
// collaboration separators are automatic; ambiguous pieces go to AI / the user.
const ARTIST_EXPLICIT_SPLIT = /\s*(?:\/|,|，|、|;|；|\|)\s*|\s+(?:feat\.?|ft\.?|featuring)\s+/i;

function normalizeArtistTokens(value) {
  const raw = Array.isArray(value) ? value : String(value === null || value === undefined ? '' : value).split(ARTIST_SPLIT);
  const out = [];
  for (const part of raw) {
    const n = normalizeText(part);
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

function splitExplicitArtistParts(value) {
  const out = [];
  const raw = String(value === null || value === undefined ? '' : value);
  for (const part of raw.split(ARTIST_EXPLICIT_SPLIT)) {
    const s = part.trim();
    if (s && !out.some((x) => x.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  return out;
}

function isAmbiguousArtistPart(part) {
  return /[&＆+＋×]|\bwith\b/i.test(String(part || ''));
}

function splitAmbiguousArtistPart(part) {
  const out = [];
  for (const s of String(part || '').split(/\s*[&＆+＋×]\s*|\s+with\s+/i)) {
    const t = s.trim();
    if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out;
}

function artistPartKey(part) {
  return String(part || '').normalize('NFKC').trim().toLowerCase();
}

function artistsOverlap(a, b) {
  const aa = normalizeArtistTokens(a);
  const bb = normalizeArtistTokens(b);
  if (!aa.length || !bb.length) return false;
  for (const x of aa) if (bb.includes(x)) return true;
  return false;
}

function canonicalArtistKey(artist) {
  return normalizeArtistTokens(artist).slice().sort().join('|');
}

function durationKey(durationMs) {
  const n = Number(durationMs) || 0;
  return n > 0 ? Math.round(n) : 0;
}

function durationMatches(aMs, bMs) {
  const a = Number(aMs) || 0;
  const b = Number(bMs) || 0;
  if (!a || !b) return null; // cannot judge
  return Math.abs(a - b) <= Math.max(2000, Math.max(a, b) * 0.02);
}

function formatRank(format) {
  const i = FORMAT_PRIORITY.indexOf(String(format || '').toLowerCase());
  return i < 0 ? 99 : i;
}

function formatSummary(tracks) {
  const formats = [];
  for (const t of tracks) {
    const f = String(t.format || '').toLowerCase();
    if (f && !formats.includes(f)) formats.push(f);
  }
  formats.sort((a, b) => formatRank(a) - formatRank(b));
  return formats;
}

function qualityScore(track) {
  const f = String(track.innerFormat || track.format || '').toLowerCase();
  let score = 0;
  if (['flac', 'wav', 'ape', 'aiff', 'alac'].includes(f)) score += 1000;
  else if (['m4a', 'aac', 'ogg', 'opus'].includes(f)) score += 500;
  else if (f === 'mp3') score += 300;
  else if (f === 'ncm') score += 250;
  score += (Number(track.bitsPerSample) || 0) * 4;
  score += (Number(track.sampleRate) || 0) / 1000;
  score += (Number(track.bitrate) || 0) / 1000;
  score += Math.min(600, (Number(track.size) || 0) / 2_000_000);
  return score;
}

function looksLikeConflictCopy(fileName) {
  const stem = path.basename(String(fileName || '')).replace(/\.[^.]+$/, '');
  return /(?:\s*[\(（]\s*\d{1,3}\s*[\)）])+\s*$/.test(stem) || /\s[-_]\s*(?:副本|copy)\s*$/i.test(stem);
}

function suggestKeep(tracks) {
  if (!tracks.length) return '';
  // Prefer the original file over conflict-renamed copies such as "Song (1).flac".
  const sorted = [...tracks].sort((a, b) => Number(looksLikeConflictCopy(a.fileName || a.path)) - Number(looksLikeConflictCopy(b.fileName || b.path))
    || qualityScore(b) - qualityScore(a) || String(a.path).length - String(b.path).length);
  return sorted[0].key;
}

function songTitles(song) {
  const out = [];
  const add = (v) => { const n = normalizeText(v); if (n && !out.includes(n)) out.push(n); };
  add(song.name || song.title || '');
  const aliases = Array.isArray(song.alias) ? song.alias : String(song.alias || '').split(/\s+\/\s+|\s*\|\s*/);
  for (const a of aliases) add(a);
  return out;
}

/**
 * Match NetEase songs against the local library.
 * Returns a map keyed by song.id:
 *   { status: 'owned' | 'suspected' | null, formats: [...], matches: [...] }
 * "owned" requires same normalized title, at least one shared artist and a
 * compatible duration (within 2 s or 2%).  Title matches that fail artist or
 * duration checks are returned as "suspected".
 */
function matchSongs(songs, tracks) {
  const byTitle = new Map();
  for (const t of tracks) {
    const titleKey = normalizeText(t.title);
    if (!titleKey) continue;
    if (!byTitle.has(titleKey)) byTitle.set(titleKey, []);
    byTitle.get(titleKey).push(t);
  }
  const result = {};
  for (const song of songs) {
    const keys = songTitles(song);
    const owned = [];
    const suspected = [];
    const seen = new Set();
    for (const tk of keys) {
      for (const t of byTitle.get(tk) || []) {
        if (seen.has(t.key)) continue;
        seen.add(t.key);
        const artistOk = artistsOverlap(song.artist, t.artist);
        const durationOk = durationMatches(song.durationMs, t.durationMs);
        const localHasArtist = normalizeArtistTokens(t.artist).length > 0;
        let confidence = 'suspected';
        let reason = '';
        if (artistOk && durationOk !== false) confidence = 'owned';
        else if (!artistOk) reason = '歌手不一致';
        else if (durationOk === false) reason = '时长不一致';
        else if (!localHasArtist) reason = '本地文件缺少歌手标签';
        const entry = {
          key: t.key, path: t.path, fileName: t.fileName, format: t.format,
          innerFormat: t.innerFormat || '', title: t.title, artist: t.artist,
          durationMs: t.durationMs, size: t.size, confidence, reason,
        };
        if (confidence === 'owned') owned.push(entry); else suspected.push(entry);
      }
    }
    owned.sort((a, b) => formatRank(a.format) - formatRank(b.format) || a.path.localeCompare(b.path));
    suspected.sort((a, b) => formatRank(a.format) - formatRank(b.format) || a.path.localeCompare(b.path));
    const matches = [...owned, ...suspected].slice(0, 24);
    result[String(song.id)] = {
      status: owned.length ? 'owned' : suspected.length ? 'suspected' : null,
      formats: formatSummary(owned.length ? owned : suspected),
      ownedCount: owned.length,
      suspectedCount: suspected.length,
      matches,
    };
  }
  return result;
}

// ---------------------------------------------------------------------------
// Music-like file heuristic
// ---------------------------------------------------------------------------

const JUNK_NAME_RE = /(提示音|通知音|通知声|系统音|系统提示|音效|铃声|来电铃声|闹钟|消息提示|信息提示|按键音|按键声|录音|语音|通话|录屏|会议录音|会议|微信语音|语音消息|录音文件|新录音|未命名录音|ringtone|notification|sound\s*effect|soundeffect|\bsfx\b|\bbeep\b|\balarm\b|voicemail|voice\s*memo|voice\s*recording|screen\s*recording|audio\s*recording|untitled|microphone)/i;
const GENERIC_NAME_RE = /^(track|audio|sound|recording|record|voice|voice ?memo|untitled|new recording|output|file|clip|sample|test|未命名|新建|无标题|新录音|录音|音频)[\s._-]*\d*$/i;
const DATE_LIKE_RE = /^(?:\d{4}[-_.]?\d{2}[-_.]?\d{2}[ T._-]?\d{0,6}|\d{8,})$/;
const TECH_AUDIO_RE = /(?:^|[_\-\s.(])(?:preview|previews|render|rendered|dereverb|reverb|karaoke|vocals?|instrumental|stems?|acapella|acappella|backing|mixdown|converted|converted_vocals|output|final|demo)(?=[_\-.\s)]|$)/i;

function isMusicLike(meta, filePath, minDurationSec = 60, options = {}) {
  const fileName = path.basename(filePath);
  const stem = fileName.replace(/\.[^.]+$/, '');
  const parentName = path.basename(path.dirname(filePath));
  const format = String(meta.format || '').toLowerCase();
  if (JUNK_NAME_RE.test(stem) || JUNK_NAME_RE.test(parentName) || JUNK_NAME_RE.test(meta.title || '')) return false;
  if (format === 'ncm') return true; // NetEase's own downloaded container; meta parsed OK
  const dur = Number(meta.durationMs) || 0;
  if (dur < Math.max(1, Number(minDurationSec) || 60) * 1000) return false;
  const hasTags = Boolean(String(meta.artist || '').trim());
  const hasDash = /\s[-–—]\s/.test(stem);
  // Auto-discovery is deliberately stricter than a user-picked library folder:
  // untagged work files such as stems, previews and numbered exports usually
  // have underscores or production words in the name.
  if (!hasTags && options && options.strict) {
    if (stem.includes('_')) return false;
    if (TECH_AUDIO_RE.test(stem)) return false;
  }
  if (hasTags || hasDash) return true;
  if (GENERIC_NAME_RE.test(stem) || DATE_LIKE_RE.test(stem)) return false;
  // Untagged files with a real-looking name and a real length are accepted
  // only when they are not tiny low-bitrate recordings.
  return (Number(meta.bitrate) || 0) >= 64000 && (Number(meta.durationMs) || 0) >= 60000;
}

// ---------------------------------------------------------------------------
// File-name helpers for organise / rename
// ---------------------------------------------------------------------------

function sanitizeFileName(name, maxLen = 170) {
  let s = String(name === null || name === undefined ? '' : name)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim();
  if (!s) return '';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(s)) s = `_${s}`;
  if (s.length > maxLen) s = s.slice(0, maxLen).trim();
  return s;
}

function sanitizeFolderSegment(name, fallback) {
  const s = sanitizeFileName(name || '', 100);
  return s || fallback;
}

function classifyParts(track, mode) {
  const artist = sanitizeFolderSegment(track.artist, '未知歌手');
  const album = sanitizeFolderSegment(track.album, '未知专辑');
  if (mode === 'artist') return [artist];
  if (mode === 'album') return [album];
  return [artist, album];
}

function uniquePath(base, reserved) {
  if (!reserved.has(base.toLowerCase()) && !fs.existsSync(base)) return base;
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length);
  let n = 1;
  for (;;) {
    const candidate = `${stem} (${n})${ext}`;
    if (!reserved.has(candidate.toLowerCase()) && !fs.existsSync(candidate)) return candidate;
    n += 1;
    if (n > 99999) return `${stem} (${Date.now()})${ext}`;
  }
}

const RENAME_TOKENS = {
  title: 'title', artist: 'artist', album: 'album', index: 'index',
  歌名: 'title', 歌曲: 'title', 歌手: 'artist', 艺人: 'artist', 专辑: 'album', 序号: 'index', 编号: 'index',
};

function renderRenameTemplate(template, track, index) {
  return String(template || '').replace(/\{([^{}]+)\}/g, (_m, rawToken) => {
    const token = RENAME_TOKENS[String(rawToken).trim().toLowerCase()] || RENAME_TOKENS[String(rawToken).trim()];
    if (!token) return '';
    if (token === 'title') return track.title || track.fileName.replace(/\.[^.]+$/, '');
    if (token === 'artist') return track.artist || '未知歌手';
    if (token === 'album') return track.album || '未知专辑';
    if (token === 'index') return String(index + 1).padStart(2, '0');
    return '';
  });
}

function computeRenamePlan(tracks, template) {
  const reserved = new Set();
  const plan = [];
  tracks.forEach((track, index) => {
    const ext = path.extname(track.fileName);
    const raw = renderRenameTemplate(template, track, index);
    const safe = sanitizeFileName(raw, 180);
    if (!safe) {
      plan.push({ key: track.key, oldPath: track.path, newPath: '', oldName: track.fileName, newName: '', status: 'invalid' });
      return;
    }
    const dir = path.dirname(track.path);
    let candidate = path.join(dir, `${safe}${ext}`);
    if (candidate.toLowerCase() === track.path.toLowerCase()) {
      reserved.add(candidate.toLowerCase());
      plan.push({ key: track.key, oldPath: track.path, newPath: path.join(dir, track.fileName), oldName: track.fileName, newName: track.fileName, status: 'unchanged' });
      return;
    }
    let suffix = 0;
    const originalCandidate = candidate;
    while (reserved.has(candidate.toLowerCase()) || (fs.existsSync(candidate) && candidate.toLowerCase() !== track.path.toLowerCase())) {
      suffix += 1;
      candidate = path.join(dir, `${safe} (${suffix})${ext}`);
      if (suffix > 9999) break;
    }
    reserved.add(candidate.toLowerCase());
    plan.push({
      key: track.key, oldPath: track.path, newPath: candidate,
      oldName: track.fileName, newName: path.basename(candidate),
      status: suffix > 0 ? 'renamedConflict' : 'rename',
      hadConflict: suffix > 0,
    });
  });
  return plan;
}

function hashFile(filePath, signal) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    let settled = false;
    const finish = (fn, arg) => { if (!settled) { settled = true; fn(arg); } };
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', (err) => finish(reject, err));
    stream.on('end', () => finish(resolve, hash.digest('hex')));
    if (signal) {
      const onAbort = () => { stream.destroy(); finish(reject, new Error('已取消')); };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * Fast identity check for the organizer's literal copies: same size, same
 * first/last 64 KB and same metadata. Full SHA-256 of all copies would read
 * tens of GB; the copy cleanup only ever targets files created by organize,
 * which are byte-for-byte copies.
 */
async function quickCopySignature(filePath, size) {
  let fh;
  try {
    fh = await fsp.open(filePath, 'r');
    const span = Math.min(65536, size);
    const head = Buffer.alloc(span);
    const tail = Buffer.alloc(span);
    if (span > 0) {
      await fh.read(head, 0, span, 0);
      await fh.read(tail, 0, span, Math.max(0, size - span));
    }
    return crypto.createHash('sha256').update(String(size)).update(head).update(tail).digest('hex');
  } finally {
    if (fh) { try { await fh.close(); } catch { /* ignore */ } }
  }
}

function buildDuplicateGroups(tracks, hashByKey) {
  const titleGroups = new Map();
  for (const t of tracks) {
    const title = normalizeText(t.title);
    const artist = canonicalArtistKey(t.artist);
    if (!title || !artist) continue;
    const k = `${title}::${artist}`;
    if (!titleGroups.has(k)) titleGroups.set(k, []);
    titleGroups.get(k).push(t);
  }
  const groups = [];
  const covered = new Set();
  const trackView = (t) => ({
    key: t.key, path: t.path, fileName: t.fileName, format: t.format, innerFormat: t.innerFormat || '',
    title: t.title, artist: t.artist, album: t.album, durationMs: t.durationMs, size: t.size,
    bitrate: t.bitrate || 0, bitsPerSample: t.bitsPerSample || null, sampleRate: t.sampleRate || 0,
    sha256: hashByKey.get(t.key) || '',
  });
  const pushGroup = (kind, list, id) => {
    if (list.length < 2) return;
    const tracksOut = list.map(trackView);
    groups.push({
      id, kind, title: list[0].title || list[0].fileName, artist: list[0].artist || '',
      tracks: tracksOut, suggestedKeepKey: suggestKeep(tracksOut),
    });
    for (const t of list) covered.add(t.key);
  };
  for (const [k, list] of titleGroups) {
    if (list.length < 2) continue;
    const baseId = crypto.createHash('sha1').update(k).digest('hex').slice(0, 12);
    // Same title+artist is only a starting point. Exact byte copies are grouped
    // by hash; other "similar" candidates must also have compatible durations.
    // This prevents covers / unrelated files with a reused title from leaking
    // into one huge duplicate group.
    const byHash = new Map();
    for (const t of list) {
      const h = hashByKey.get(t.key);
      if (!h) continue;
      if (!byHash.has(h)) byHash.set(h, []);
      byHash.get(h).push(t);
    }
    const exactKeys = new Set();
    let exactIndex = 0;
    for (const [h, hl] of byHash) {
      if (hl.length < 2) continue;
      pushGroup('exact', hl, `song-${baseId}-${h.slice(0, 8)}-${exactIndex++}`);
      for (const t of hl) exactKeys.add(t.key);
    }
    const rest = list.filter((t) => !exactKeys.has(t.key));
    if (rest.length >= 2) {
      const clusters = [];
      for (const t of rest) {
        let cluster = null;
        for (const c of clusters) {
          const ok = durationMatches(c[0].durationMs, t.durationMs);
          if (ok === true || ok === null) { cluster = c; break; }
        }
        if (!cluster) { cluster = []; clusters.push(cluster); }
        cluster.push(t);
      }
      clusters.forEach((c, idx) => pushGroup('similar', c, `song-${baseId}-similar-${idx}`));
    }
  }
  // Byte-identical files that are not already represented by a title/artist
  // group (typically untagged files).
  const byHash = new Map();
  for (const t of tracks) {
    const h = hashByKey.get(t.key);
    if (!h) continue;
    if (!byHash.has(h)) byHash.set(h, []);
    byHash.get(h).push(t);
  }
  for (const [h, list] of byHash) {
    if (list.length < 2) continue;
    if (list.every((t) => covered.has(t.key))) continue;
    const tracksOut = list.map(trackView);
    groups.push({
      id: `hash-${h.slice(0, 12)}`,
      kind: 'exact',
      title: list[0].title || list[0].fileName,
      artist: list[0].artist || '',
      tracks: tracksOut,
      suggestedKeepKey: suggestKeep(tracksOut),
      note: '文件内容完全相同',
    });
  }
  groups.sort((a, b) => (a.kind === b.kind ? b.tracks.length - a.tracks.length : a.kind === 'exact' ? -1 : 1));
  return groups;
}

function buildLyricDuplicateGroups(lyrics, hashByKey, ownerByLyricKey = null) {
  // Content equality alone is not enough: two different songs can legitimately
  // share the same .lrc text ("纯音乐，请欣赏", a template, etc.). Only group
  // lyric files that also belong to the same song (owner key from its track).
  const byOwnerAndHash = new Map();
  for (const l of lyrics) {
    const hash = hashByKey.get(l.key);
    if (!hash) continue;
    const owner = ownerByLyricKey && ownerByLyricKey.get(l.key);
    if (!owner) continue;
    const k = `${owner}::${hash}`;
    if (!byOwnerAndHash.has(k)) byOwnerAndHash.set(k, { hash, list: [] });
    byOwnerAndHash.get(k).list.push(l);
  }
  const groups = [];
  for (const { hash, list } of byOwnerAndHash.values()) {
    if (list.length < 2) continue;
    const tracks = list.map((l) => ({
      key: l.key, path: l.path, fileName: l.fileName, size: l.size || 0, format: 'lrc', sha256: hash,
    }));
    tracks.sort((a, b) => a.path.localeCompare(b.path, 'zh-CN'));
    groups.push({
      id: `lrc-${sha1(hash).slice(0, 12)}`, kind: 'lyrics', title: tracks[0].fileName, artist: '歌词',
      tracks, suggestedKeepKey: tracks[0].key,
    });
  }
  groups.sort((a, b) => b.tracks.length - a.tracks.length || a.title.localeCompare(b.title, 'zh-CN'));
  return groups;
}

// ---------------------------------------------------------------------------
// Service factory
// ---------------------------------------------------------------------------

function createLibraryService({ userData, getSettings, trashItem, onUpdate, onProgress, classifyArtist }) {
  const stateFile = path.join(userData, 'local-library.json');
  let db = { roots: [], files: [], tracks: [], lyrics: [], artistDecisions: {}, artistCopies: [], scannedAt: 0 };
  let status = 'idle';
  let progress = { phase: 'idle', done: 0, total: 0, current: '' };
  let lastError = '';
  let lastStats = null;
  let scanPromise = null;
  let scanQueued = false;
  let scanAbort = null;
  let matchCache = null;
  let taskAbort = null;

  function load() {
    try {
      if (!fs.existsSync(stateFile)) return;
      const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      const roots = Array.isArray(raw.roots) ? raw.roots.map((r) => (typeof r === 'string'
        ? { id: sha1(path.resolve(r)), path: path.resolve(r), label: '', addedAt: 0 }
        : { id: r.id || sha1(r.path), path: r.path, label: r.label || '', addedAt: r.addedAt || 0 })).filter((r) => r.path) : [];
      const files = Array.isArray(raw.files) ? raw.files.filter((p) => typeof p === 'string') : [];
      db = {
        roots,
        files: files.map((p) => path.resolve(p)),
        tracks: Array.isArray(raw.tracks) ? raw.tracks : [],
        lyrics: Array.isArray(raw.lyrics) ? raw.lyrics : [],
        artistDecisions: raw.artistDecisions && typeof raw.artistDecisions === 'object' ? raw.artistDecisions : {},
        artistCopies: Array.isArray(raw.artistCopies) ? raw.artistCopies.filter((p) => typeof p === 'string') : [],
        scannedAt: Number(raw.scannedAt) || 0,
      };
    } catch {
      db = { roots: [], files: [], tracks: [], lyrics: [], artistDecisions: {}, artistCopies: [], scannedAt: 0 };
    }
  }

  function snapshot() {
    return {
      roots: db.roots.map((r) => ({ ...r })),
      files: [...db.files],
      tracks: db.tracks,
      lyrics: db.lyrics,
      artistDecisions: { ...db.artistDecisions },
      artistCopies: [...db.artistCopies],
      scannedAt: db.scannedAt,
      status,
      progress: { ...progress },
      error: lastError,
      stats: lastStats,
    };
  }

  function persist() {
    try {
      fs.mkdirSync(userData, { recursive: true });
      const tmp = `${stateFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({
        version: 2, roots: db.roots, files: db.files, tracks: db.tracks,
        lyrics: db.lyrics, artistDecisions: db.artistDecisions, artistCopies: db.artistCopies,
        scannedAt: db.scannedAt,
      }), 'utf8');
      fs.renameSync(tmp, stateFile);
    } catch { /* ignore persistence failure */ }
  }

  function emitUpdate() {
    if (onUpdate) { try { onUpdate(snapshot()); } catch { /* ignore */ } }
  }

  function emitProgress(p) {
    if (onProgress) { try { onProgress(p); } catch { /* ignore */ } }
  }

  function readMinDuration() {
    try { return Math.max(1, Number(getSettings()?.minMusicDurationSec) || 60); } catch { return 60; }
  }

  function isUnderAnyRoot(filePath, roots) {
    const lower = path.resolve(filePath).toLowerCase();
    for (const r of roots || db.roots) {
      const root = path.resolve(r.path || r).toLowerCase().replace(/[\\/]+$/, '');
      if (lower === root || lower.startsWith(`${root}${path.sep}`)) return true;
    }
    return false;
  }

  async function collectCandidates(roots, manualFiles, shouldAbort) {
    const map = new Map();
    const lyricMap = new Map();
    const excluded = (name) => SKIP_DIR_NAMES.has(String(name).toLowerCase());
    for (const f of manualFiles) {
      if (!isSupportedAudio(f)) continue;
      map.set(path.resolve(f).toLowerCase(), { path: path.resolve(f), manual: true });
    }
    for (const root of roots) {
      if (shouldAbort && shouldAbort()) return { map, aborted: true };
      const start = path.resolve(root.path);
      let st;
      try { st = await fsp.stat(start); } catch { continue; }
      if (st.isFile()) {
        if (isSupportedAudio(start) && !map.has(start.toLowerCase())) map.set(start.toLowerCase(), { path: start, manual: false });
        continue;
      }
      if (!st.isDirectory()) continue;
      const stack = [start];
      while (stack.length) {
        if (shouldAbort && shouldAbort()) return { map, aborted: true };
        const dir = stack.pop();
        let entries;
        try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
        for (const entry of entries) {
          if (entry.isSymbolicLink()) continue;
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            if (!excluded(entry.name)) stack.push(full);
          } else if (entry.isFile()) {
            const lower = full.toLowerCase();
            if (isSupportedAudio(entry.name)) {
              if (!map.has(lower)) map.set(lower, { path: full, manual: false });
            } else if (normalizedExt(entry.name) === '.lrc' && !lyricMap.has(lower)) {
              lyricMap.set(lower, { path: full });
            }
          }
        }
      }
    }
    return { map, lyricMap, aborted: false };
  }

  async function runScanOnce() {
    const minDur = readMinDuration();
    status = 'scanning';
    lastError = '';
    scanAbort = { aborted: false };
    const aborted = () => scanAbort && scanAbort.aborted;
    progress = { phase: 'collecting', done: 0, total: 0, current: '' };
    emitUpdate();
    const started = Date.now();
    try {
      const { map, lyricMap } = await collectCandidates(db.roots, db.files, aborted);
      if (aborted()) return;
      const candidates = Array.from(map.values());
      const lyrics = [];
      for (const l of lyricMap.values()) {
        try {
          const st = await fsp.stat(l.path);
          if (!st.isFile()) continue;
          lyrics.push({
            key: sha1(path.resolve(l.path).toLowerCase()), path: path.resolve(l.path),
            dir: path.dirname(path.resolve(l.path)), fileName: path.basename(l.path),
            format: 'lrc', size: st.size, mtimeMs: st.mtimeMs,
          });
        } catch { /* lyrics are auxiliary; skip unreadable files */ }
      }
      lyrics.sort((a, b) => a.path.localeCompare(b.path, 'zh-CN', { numeric: true }));
      const lyricByPlace = new Map();
      for (const l of lyrics) {
        const stem = l.fileName.replace(/\.lrc$/i, '').toLowerCase();
        lyricByPlace.set(`${l.dir.toLowerCase()}|${stem}`, l.path);
      }
      progress = { phase: 'reading', done: 0, total: candidates.length, current: '' };
      emitProgress({ kind: 'scan', ...progress });
      const tracks = [];
      let skipped = 0;
      let errors = 0;
      let lastEmit = 0;
      for (let i = 0; i < candidates.length; i += 1) {
        if (aborted()) return;
        const c = candidates[i];
        try {
          const st = await fsp.stat(c.path);
          if (!st.isFile()) { skipped += 1; continue; }
          const meta = readAudioMeta(c.path);
          if (!c.manual && !isMusicLike(meta, c.path, minDur, { strict: true })) { skipped += 1; continue; }
          const ext = normalizedExt(c.path);
          const format = meta.format || formatFromExt(ext);
          const fullKey = path.resolve(c.path).toLowerCase();
          const trackPath = path.resolve(c.path);
          const trackDir = path.dirname(trackPath);
          const stemLower = path.basename(c.path).replace(/\.[^.]+$/, '').toLowerCase();
          const lyricPath = lyricByPlace.get(`${trackDir.toLowerCase()}|${stemLower}`)
            || lyricByPlace.get(`${path.join(trackDir, '歌词').toLowerCase()}|${stemLower}`) || '';
          tracks.push({
            key: sha1(fullKey),
            path: path.resolve(c.path),
            dir: path.dirname(path.resolve(c.path)),
            fileName: path.basename(c.path),
            format,
            innerFormat: meta.innerFormat || '',
            title: meta.title || fallbackFromFileName(path.basename(c.path)).title,
            artist: meta.artist || '',
            album: meta.album || '',
            subtitle: meta.subtitle || '',
            releaseDate: meta.releaseDate || '',
            genre: meta.genre || '',
            language: meta.language || '',
            missingFields: Array.isArray(meta.missingFields) ? meta.missingFields : [],
            durationMs: meta.durationMs || 0,
            sampleRate: meta.sampleRate || 0,
            channels: meta.channels || 0,
            bitsPerSample: meta.bitsPerSample || null,
            bitrate: meta.bitrate || 0,
            size: st.size,
            mtimeMs: st.mtimeMs,
            manual: Boolean(c.manual),
            lyricPath,
          });
        } catch {
          skipped += 1;
          errors += 1;
        }
        progress = { phase: 'reading', done: i + 1, total: candidates.length, current: path.basename(c.path) };
        const now = Date.now();
        if (now - lastEmit > 90 || i === candidates.length - 1) {
          lastEmit = now;
          emitProgress({ kind: 'scan', ...progress });
        }
        if ((i & 7) === 7) await new Promise((r) => setImmediate(r));
      }
      if (aborted()) return;
      // add files that were only present as manual files but failed to parse? keep none.
      tracks.sort((a, b) => (a.artist || '未知歌手').localeCompare(b.artist || '未知歌手', 'zh-CN') || (a.title || '').localeCompare(b.title || '', 'zh-CN') || a.path.localeCompare(b.path));
      db.tracks = tracks;
      db.lyrics = lyrics;
      const alivePaths = new Set([...tracks.map((t) => t.path.toLowerCase()), ...lyrics.map((l) => l.path.toLowerCase())]);
      db.artistCopies = (db.artistCopies || []).filter((p) => alivePaths.has(path.resolve(p).toLowerCase()));
      db.scannedAt = Date.now();
      matchCache = null;
      lastStats = { candidates: candidates.length, included: tracks.length, skipped, errors, lyrics: lyrics.length, elapsedMs: Date.now() - started };
      status = 'idle';
      progress = { phase: 'done', done: candidates.length, total: candidates.length, current: '' };
      persist();
      emitProgress({ kind: 'scan', ...progress });
    } catch (err) {
      lastError = err && err.message ? err.message : String(err);
      status = 'error';
    } finally {
      scanAbort = null;
      emitUpdate();
    }
  }

  function scheduleScan() {
    if (scanPromise) { scanQueued = true; return scanPromise; }
    scanPromise = (async () => {
      do {
        scanQueued = false;
        await runScanOnce();
      } while (scanQueued);
    })().finally(() => { scanPromise = null; });
    return scanPromise;
  }

  function addSources({ roots = [], files = [], label = '' } = {}) {
    let changed = false;
    const existingRoots = new Set(db.roots.map((r) => path.resolve(r.path).toLowerCase()));
    for (const raw of roots) {
      if (typeof raw !== 'string' || !raw.trim()) continue;
      const resolved = path.resolve(raw);
      const lower = resolved.toLowerCase();
      if (existingRoots.has(lower)) continue;
      let st;
      try { st = fs.statSync(resolved); } catch { continue; }
      if (!st.isDirectory()) continue;
      existingRoots.add(lower);
      db.roots.push({ id: sha1(resolved), path: resolved, label, addedAt: Date.now() });
      changed = true;
    }
    const existingFiles = new Set(db.files.map((f) => path.resolve(f).toLowerCase()));
    for (const raw of files) {
      if (typeof raw !== 'string' || !raw.trim()) continue;
      const resolved = path.resolve(raw);
      const lower = resolved.toLowerCase();
      if (existingFiles.has(lower) || !isSupportedAudio(resolved)) continue;
      // Explicitly chosen files are kept even if their parent folder is also a root.
      existingFiles.add(lower);
      db.files.push(resolved);
      changed = true;
    }
    if (changed) {
      matchCache = null;
      persist();
      emitUpdate();
      scheduleScan().catch(() => {});
    }
    return snapshot();
  }

  function removeRoot(idOrPath) {
    const before = db.roots.length;
    db.roots = db.roots.filter((r) => r.id !== idOrPath && r.path.toLowerCase() !== String(idOrPath || '').toLowerCase());
    if (db.roots.length !== before) {
      persist();
      emitUpdate();
      scheduleScan().catch(() => {});
    }
    return snapshot();
  }

  function clearSources() {
    db.roots = [];
    db.files = [];
    db.lyrics = [];
    db.artistCopies = [];
    matchCache = null;
    persist();
    emitUpdate();
    scheduleScan().catch(() => {});
    return snapshot();
  }

  async function rescan() {
    await scheduleScan();
    return snapshot();
  }

  function match(songs) {
    if (!Array.isArray(songs) || !songs.length) return {};
    return matchSongs(songs, db.tracks);
  }

  function trackByKey(key) { return db.tracks.find((t) => t.key === key); }

  function scopedTracks(keys) {
    if (Array.isArray(keys) && keys.length) {
      const set = new Set(keys);
      return db.tracks.filter((t) => set.has(t.key));
    }
    return db.tracks.slice();
  }

  // -------- artist folder resolution (multi-artist / band-name ambiguity) --------
  function resolveArtistNames(raw) {
    const names = [];
    const unresolved = [];
    const add = (name) => {
      const s = String(name || '').trim();
      if (s && !names.some((x) => x.toLowerCase() === s.toLowerCase())) names.push(s);
    };
    for (const part of splitExplicitArtistParts(raw)) {
      if (!isAmbiguousArtistPart(part)) { add(part); continue; }
      const decision = db.artistDecisions[artistPartKey(part)];
      if (!decision) { add(part); unresolved.push(part); continue; }
      if (decision.split) {
        const parts = Array.isArray(decision.names) && decision.names.length >= 2 ? decision.names : splitAmbiguousArtistPart(part);
        for (const s of parts) add(s);
      } else {
        add(part);
      }
    }
    return { names, unresolved };
  }

  async function analyzeArtists(rawArtists) {
    const rawList = Array.from(new Set((Array.isArray(rawArtists) ? rawArtists : []).map((x) => String(x || '').trim()).filter(Boolean)));
    const pendingMap = new Map();
    let aiChecked = 0;
    let aiError = '';
    let changed = false;
    for (const raw of rawList) {
      for (const part of splitExplicitArtistParts(raw)) {
        if (!isAmbiguousArtistPart(part)) continue;
        const key = artistPartKey(part);
        if (db.artistDecisions[key]) continue;
        if (pendingMap.has(key)) {
          const p = pendingMap.get(key);
          if (!p.raws.includes(raw)) p.raws.push(raw);
          continue;
        }
        const pending = { token: part, raws: [raw], suggestion: null, confidence: null, reason: '' };
        if (!aiError && typeof classifyArtist === 'function') {
          aiChecked += 1;
          try {
            const verdict = await classifyArtist(part);
            if (verdict && ['group', 'collaboration'].includes(verdict.kind)
              && typeof verdict.confidence === 'number' && verdict.confidence >= 0.72) {
              const names = verdict.kind === 'collaboration'
                ? (Array.isArray(verdict.names) && verdict.names.length >= 2 ? verdict.names : splitAmbiguousArtistPart(part))
                : [part];
              db.artistDecisions[key] = {
                split: verdict.kind === 'collaboration', names,
                source: 'ai', confidence: verdict.confidence, updatedAt: Date.now(),
              };
              changed = true;
              continue;
            }
            pending.suggestion = verdict && verdict.kind === 'collaboration' ? 'split' : verdict && verdict.kind === 'group' ? 'group' : null;
            pending.confidence = verdict && typeof verdict.confidence === 'number' ? verdict.confidence : null;
            pending.reason = verdict && verdict.kind === 'uncertain' ? 'AI 表示拿不准' : 'AI 置信度不够，请你决定';
          } catch (err) {
            aiError = (err && err.message) || String(err);
            pending.reason = aiError;
          }
        } else if (!aiError) {
          pending.reason = '尚未配置 AI，无法确认这个歌手字段是否应拆分';
        } else {
          pending.reason = aiError;
        }
        pendingMap.set(key, pending);
      }
    }
    if (changed) { persist(); emitUpdate(); }
    return {
      artists: rawList.map((raw) => {
        const r = resolveArtistNames(raw);
        return { raw, names: r.names, unresolved: r.unresolved };
      }),
      pending: Array.from(pendingMap.values()),
      aiChecked, aiError,
    };
  }

  function setArtistDecisions(decisions) {
    let changed = false;
    for (const d of (Array.isArray(decisions) ? decisions : [])) {
      const token = String((d && d.token) || '').trim();
      if (!token) continue;
      const split = Boolean(d.split);
      let names = split ? (Array.isArray(d.names) ? d.names.map((x) => String(x || '').trim()).filter(Boolean) : []) : [token];
      if (split && names.length < 2) names = splitAmbiguousArtistPart(token);
      if (split && names.length < 2) continue;
      db.artistDecisions[artistPartKey(token)] = {
        split, names: names.length ? names : [token], source: 'user', confidence: 1, updatedAt: Date.now(),
      };
      changed = true;
    }
    if (changed) { persist(); emitUpdate(); }
    return { changed };
  }

  function artistFolderNames(raw) {
    const r = resolveArtistNames(raw);
    if (r.unresolved.length) {
      throw new Error(`歌手组合尚未确认：${r.unresolved.join('、')}。请重新点击开始整理，确认是组合还是多歌手合作。`);
    }
    return r.names.length ? r.names : ['未知歌手'];
  }

  function organizeSubdirs(track, mode) {
    const album = sanitizeFolderSegment(track.album, '未知专辑');
    if (mode === 'album') return [[album]];
    const artists = artistFolderNames(track.artist).map((a) => sanitizeFolderSegment(a, '未知歌手'));
    if (mode === 'artist') return artists.map((a) => [a]);
    return artists.map((a) => [a, album]);
  }

  async function organize({ mode = 'artist-album', action = 'copy', targetDir, keys = null, addTargetToLibrary = false } = {}) {
    if (!ORGANIZE_MODES.includes(mode)) throw new Error('无效的分类方式');
    if (!['copy', 'move'].includes(action)) throw new Error('无效的整理方式');
    if (typeof targetDir !== 'string' || !targetDir.trim()) throw new Error('请先选择整理目标文件夹');
    const target = path.resolve(targetDir.trim());
    const copySet = new Set((db.artistCopies || []).map((p) => path.resolve(p).toLowerCase()));
    const scoped = scopedTracks(keys);
    const allTracks = scoped.filter((t) => !copySet.has(path.resolve(t.path).toLowerCase()));
    const skippedCopies = scoped.length - allTracks.length;
    if (!allTracks.length) throw new Error(skippedCopies ? '选中的都是多歌手分类副本，已自动跳过，不会再次整理' : '没有可整理的歌曲');
    // Fail fast with a clear message before creating any files when an
    // ambiguous artist name has not been resolved yet.
    if (mode !== 'album') {
      const unresolved = new Set();
      for (const t of allTracks) for (const u of resolveArtistNames(t.artist).unresolved) unresolved.add(u);
      if (unresolved.size) throw new Error(`歌手组合尚未确认：${Array.from(unresolved).join('、')}。请重新点击开始整理，确认是组合还是多歌手合作。`);
    }
    await fsp.mkdir(target, { recursive: true }).catch((err) => { throw new Error(`无法创建目标目录：${err.message}`); });
    const tracks = allTracks;
    const total = tracks.length;
    const reserved = new Set();
    const errors = [];
    const lyricErrors = [];
    const sample = [];
    let succeeded = 0; let skipped = 0; let failed = 0;
    let copiesCreated = 0; let lyricCopied = 0;
    const newArtistCopies = new Set();
    const undoCreated = []; const undoMovedAudio = []; const undoMovedLyrics = [];
    let addedRootId = '';
    const started = Date.now();
    for (let i = 0; i < tracks.length; i += 1) {
      if (taskAbort && taskAbort.aborted) break;
      const t = tracks[i];
      try {
        if (!fs.existsSync(t.path)) throw new Error('源文件不存在或已被移动');
        const subdirs = organizeSubdirs(t, mode);
        const uniqueDirs = [];
        const seenDir = new Set();
        for (const sub of subdirs) {
          const destDir = path.join(target, ...sub);
          const key = destDir.toLowerCase();
          if (seenDir.has(key)) continue;
          seenDir.add(key); uniqueDirs.push(destDir);
        }
        const artists = mode === 'album' ? [] : artistFolderNames(t.artist);
        const multiArtist = mode !== 'album' && artists.length > 1;
        const plan = [];
        for (const destDir of uniqueDirs) {
          await fsp.mkdir(destDir, { recursive: true });
          let candidate = path.join(destDir, t.fileName);
          const same = candidate.toLowerCase() === t.path.toLowerCase();
          let dest = candidate;
          if (!same) {
            // Repeated organise must be idempotent: when the destination
            // already holds the same audio bytes, leave it alone instead of
            // producing yet another "Song (1).flac".
            let alreadySame = false;
            try {
              const stD = await fsp.stat(candidate);
              if (stD.isFile()) {
                const stS = await fsp.stat(t.path);
                if (stS.size === stD.size) {
                  const a = await quickCopySignature(t.path, stS.size);
                  const b = await quickCopySignature(candidate, stD.size);
                  alreadySame = a === b;
                }
              }
            } catch { /* destination does not exist yet */ }
            if (alreadySame) {
              plan.push({ destDir, dest: candidate, same: true });
              continue;
            }
            dest = uniquePath(candidate, reserved);
            reserved.add(dest.toLowerCase());
          }
          plan.push({ destDir, dest, same });
        }
        const actionable = plan.filter((p) => !p.same);
        if (!actionable.length) {
          skipped += 1;
        } else {
          let sourceRemoved = false;
          if (action === 'copy') {
            for (const p of actionable) {
              await fsp.copyFile(t.path, p.dest, fs.constants.COPYFILE_EXCL);
              copiesCreated += 1;
              undoCreated.push(p.dest);
              // The original source stays visible; every extra artist copy is hidden.
              if (multiArtist) newArtistCopies.add(p.dest);
              if (sample.length < 40) sample.push({ title: t.title, artist: t.artist, from: t.path, to: p.dest });
            }
          } else if (actionable.length === 1) {
            const dest = actionable[0].dest;
            try {
              await fsp.rename(t.path, dest);
            } catch (err) {
              if (err && err.code === 'EXDEV') {
                await fsp.copyFile(t.path, dest, fs.constants.COPYFILE_EXCL);
                await fsp.unlink(t.path);
              } else throw err;
            }
            copiesCreated += 1;
            sourceRemoved = true;
            undoMovedAudio.push({ from: t.path, to: dest });
            if (sample.length < 40) sample.push({ title: t.title, artist: t.artist, from: t.path, to: dest });
          } else {
            // Moving a multi-artist track still leaves one copy in every
            // artist's folder; then the original is removed. The first
            // destination becomes the primary visible file.
            for (let ai = 0; ai < actionable.length; ai += 1) {
              const p = actionable[ai];
              await fsp.copyFile(t.path, p.dest, fs.constants.COPYFILE_EXCL);
              copiesCreated += 1;
              if (ai === 0) undoMovedAudio.push({ from: t.path, to: p.dest });
              else undoCreated.push(p.dest);
              if (multiArtist && ai > 0) newArtistCopies.add(p.dest);
              if (sample.length < 40) sample.push({ title: t.title, artist: t.artist, from: t.path, to: p.dest });
            }
            await fsp.unlink(t.path);
            sourceRemoved = true;
          }
          if (sourceRemoved) {
            const srcLower = t.path.toLowerCase();
            const beforeFiles = db.files.length;
            db.files = db.files.filter((f) => f.toLowerCase() !== srcLower);
            if (db.files.length !== beforeFiles) persist();
          }
          succeeded += 1;

          // Companion LRC: put it into <classified folder>\歌词 together with
          // each audio copy. When moving, the source LRC is removed once all
          // new copies have been written successfully.
          const lyricPath = t.lyricPath && fs.existsSync(t.lyricPath) ? t.lyricPath : '';
          if (lyricPath) {
            const lrcName = path.basename(lyricPath);
            const seenLrc = new Set();
            let lyricOk = true;
            let movedLyricRecorded = false;
            for (const p of actionable) {
              const lrcDir = path.join(p.destDir, '歌词');
              if (seenLrc.has(lrcDir.toLowerCase())) continue;
              seenLrc.add(lrcDir.toLowerCase());
              await fsp.mkdir(lrcDir, { recursive: true });
              let ldest = path.join(lrcDir, lrcName);
              if (ldest.toLowerCase() === lyricPath.toLowerCase()) continue;
              if (fs.existsSync(ldest)) {
                try {
                  if ((await fsp.readFile(ldest)).equals(await fsp.readFile(lyricPath))) continue;
                } catch { /* fall through to unique name */ }
              }
              ldest = uniquePath(ldest, reserved);
              reserved.add(ldest.toLowerCase());
              try {
                await fsp.copyFile(lyricPath, ldest, fs.constants.COPYFILE_EXCL);
                lyricCopied += 1;
                if (action === 'move' && !movedLyricRecorded) { undoMovedLyrics.push({ from: lyricPath, to: ldest }); movedLyricRecorded = true; }
                else undoCreated.push(ldest);
                if (multiArtist) newArtistCopies.add(ldest);
              } catch (err) {
                lyricOk = false;
                lyricErrors.push({ path: lyricPath, title: `[歌词] ${t.title || t.fileName}`, error: (err && err.message) || String(err) });
              }
            }
            if (action === 'move' && lyricOk && movedLyricRecorded) {
              try { await fsp.unlink(lyricPath); } catch { /* rescan will report if still there */ }
            }
          }
        }
      } catch (err) {
        failed += 1;
        errors.push({ path: t.path, title: t.title, error: (err && err.message) || String(err) });
      }
      emitProgress({ kind: 'task', task: 'organize', done: i + 1, total, current: t.title || t.fileName });
      await new Promise((r) => setImmediate(r));
    }
    if (newArtistCopies.size) {
      db.artistCopies = Array.from(new Set([...(db.artistCopies || []), ...newArtistCopies]));
    }
    if (addTargetToLibrary) {
      const exists = db.roots.some((r) => r.path.toLowerCase() === target.toLowerCase());
      if (!exists) { addedRootId = sha1(target); db.roots.push({ id: addedRootId, path: target, label: '整理归档', addedAt: Date.now() }); }
    }
    persist();
    if (action === 'move' || addTargetToLibrary) {
      matchCache = null;
      await scheduleScan();
    } else {
      emitUpdate();
    }
    return {
      total, succeeded, skipped, failed, copiesCreated, lyricCopied,
      skippedCopies,
      errors: errors.slice(0, 100), lyricErrors: lyricErrors.slice(0, 100),
      sample, targetDir: target, mode, action,
      addedRoot: addTargetToLibrary ? target : '', elapsedMs: Date.now() - started,
      undo: { createdPaths: undoCreated, movedAudio: undoMovedAudio, movedLyrics: undoMovedLyrics, addedRootId },
    };
  }

  function renamePreview({ template, keys = null } = {}) {
    if (typeof template !== 'string' || !template.trim()) throw new Error('请先选择或输入命名格式');
    const tracks = scopedTracks(keys);
    if (!tracks.length) throw new Error('没有可改名的歌曲');
    const plan = computeRenamePlan(tracks, template.trim());
    return {
      plan: plan.slice(0, 200),
      total: plan.length,
      renameCount: plan.filter((x) => x.status === 'rename' || x.status === 'renamedConflict').length,
      unchangedCount: plan.filter((x) => x.status === 'unchanged').length,
      conflictCount: plan.filter((x) => x.status === 'renamedConflict').length,
      invalidCount: plan.filter((x) => x.status === 'invalid').length,
    };
  }

  async function renameApply({ template, keys = null } = {}) {
    if (typeof template !== 'string' || !template.trim()) throw new Error('请先选择或输入命名格式');
    const tracks = scopedTracks(keys);
    if (!tracks.length) throw new Error('没有可改名的歌曲');
    const plan = computeRenamePlan(tracks, template.trim());
    const errors = [];
    const lyricErrors = [];
    const lrcReserved = new Set();
    let lyricRenamed = 0;
    let renamed = 0; let skipped = 0; let failed = 0;
    const undoAudioPairs = []; const undoLyricPairs = [];
    const total = plan.length;
    const started = Date.now();
    for (let i = 0; i < plan.length; i += 1) {
      const item = plan[i];
      if (taskAbort && taskAbort.aborted) break;
      if (item.status === 'unchanged') { skipped += 1; continue; }
      if (item.status === 'invalid') { skipped += 1; continue; }
      try {
        await fsp.rename(item.oldPath, item.newPath);
        renamed += 1;
        undoAudioPairs.push({ from: item.oldPath, to: item.newPath });
        const oldLower = item.oldPath.toLowerCase();
        const idx = db.files.findIndex((f) => f.toLowerCase() === oldLower);
        if (idx >= 0) db.files[idx] = item.newPath;
        const copyIdx = (db.artistCopies || []).findIndex((p) => p.toLowerCase() === oldLower);
        if (copyIdx >= 0) db.artistCopies[copyIdx] = item.newPath;
        const oldTrack = tracks.find((t) => t.key === item.key);
        if (oldTrack && oldTrack.lyricPath && fs.existsSync(oldTrack.lyricPath)) {
          try {
            const oldLrc = oldTrack.lyricPath;
            const ext = path.extname(oldLrc) || '.lrc';
            const newLrcName = path.basename(item.newPath, path.extname(item.newPath)) + ext;
            const lrcDir = path.dirname(oldLrc);
            let newLrc = path.join(lrcDir, newLrcName);
            if (newLrc.toLowerCase() !== oldLrc.toLowerCase()) {
              if (lrcReserved.has(newLrc.toLowerCase()) || fs.existsSync(newLrc)) newLrc = uniquePath(newLrc, lrcReserved);
              lrcReserved.add(newLrc.toLowerCase());
              await fsp.rename(oldLrc, newLrc);
              lyricRenamed += 1;
              undoLyricPairs.push({ from: oldLrc, to: newLrc });
              const oldLrcLower = oldLrc.toLowerCase();
              const li = db.lyrics.findIndex((l) => l.path.toLowerCase() === oldLrcLower);
              if (li >= 0) {
                db.lyrics[li] = {
                  ...db.lyrics[li], path: newLrc, dir: path.dirname(newLrc),
                  fileName: path.basename(newLrc), key: sha1(path.resolve(newLrc).toLowerCase()),
                  lyricPath: undefined,
                };
              }
              const ci = (db.artistCopies || []).findIndex((p) => p.toLowerCase() === oldLrcLower);
              if (ci >= 0) db.artistCopies[ci] = newLrc;
            }
          } catch (err) {
            lyricErrors.push({ path: oldTrack.lyricPath, error: (err && err.message) || String(err) });
          }
        }
      } catch (err) {
        failed += 1;
        errors.push({ path: item.oldPath, error: (err && err.message) || String(err) });
      }
      emitProgress({ kind: 'task', task: 'rename', done: i + 1, total, current: item.newName });
      await new Promise((r) => setImmediate(r));
    }
    if (renamed > 0) {
      persist();
      matchCache = null;
      await scheduleScan();
    }
    return {
      total, renamed, skipped, failed, lyricRenamed, lyricErrors: lyricErrors.slice(0, 50),
      errors: errors.slice(0, 100), plan: plan.slice(0, 60), elapsedMs: Date.now() - started,
      undo: { audioPairs: undoAudioPairs, lyricPairs: undoLyricPairs },
    };
  }

  async function findDuplicates() {
    const tracks = db.tracks.filter((t) => { try { return fs.existsSync(t.path); } catch { return false; } });
    const sizeGroups = new Map();
    for (const t of tracks) {
      const k = `${t.size}`;
      if (!sizeGroups.has(k)) sizeGroups.set(k, []);
      sizeGroups.get(k).push(t);
    }
    const titleGroups = new Map();
    for (const t of tracks) {
      const title = normalizeText(t.title);
      const artist = canonicalArtistKey(t.artist);
      if (!title || !artist) continue;
      const k = `${title}::${artist}`;
      if (!titleGroups.has(k)) titleGroups.set(k, []);
      titleGroups.get(k).push(t);
    }
    const toHash = new Map();
    for (const list of sizeGroups.values()) if (list.length > 1) for (const t of list) toHash.set(t.key, t);
    for (const list of titleGroups.values()) if (list.length > 1) for (const t of list) toHash.set(t.key, t);
    const list = Array.from(toHash.values());
    const hashByKey = new Map();
    const hashErrors = [];
    const total = list.length;
    emitProgress({ kind: 'task', task: 'duplicates', done: 0, total, current: '' });
    for (let i = 0; i < list.length; i += 1) {
      const t = list[i];
      try { hashByKey.set(t.key, await hashFile(t.path)); }
      catch (err) { hashErrors.push({ path: t.path, error: (err && err.message) || String(err) }); }
      emitProgress({ kind: 'task', task: 'duplicates', done: i + 1, total, current: t.fileName });
      await new Promise((r) => setImmediate(r));
    }
    const allGroups = buildDuplicateGroups(tracks, hashByKey);
    const copySet = new Set((db.artistCopies || []).map((p) => path.resolve(p).toLowerCase()));
    const groups = [];
    const artistCopyGroups = [];
    for (const g of allGroups) {
      // Copies intentionally created by multi-artist folder splitting must not
      // be offered for cleanup as duplicates.
      if (g.tracks.some((t) => copySet.has(path.resolve(t.path).toLowerCase()))) {
        g.classification = 'artist-copy';
        artistCopyGroups.push(g);
        continue;
      }
      let multiArtist = false;
      for (const t of g.tracks) {
        const r = resolveArtistNames(t.artist);
        if (r.unresolved.length || r.names.length > 1) { multiArtist = true; break; }
      }
      if (multiArtist) g.needsArtistConfirm = true;
      groups.push(g);
    }
    // Hash all indexed LRC files; identical lyrics are listed separately as
    // "歌词重复". Lyrics intentionally copied into artist folders are skipped.
    const lyrics = (db.lyrics || []).filter((l) => { try { return fs.existsSync(l.path); } catch { return false; } });
    const lyricHashByKey = new Map();
    const lyricHashErrors = [];
    for (const l of lyrics) {
      try { lyricHashByKey.set(l.key, await hashFile(l.path)); }
      catch (err) { lyricHashErrors.push({ path: l.path, error: (err && err.message) || String(err) }); }
    }
    // Tie each lyric to the identity of the track it belongs to. Identical
    // text on two different songs must never be offered for cleanup.
    const lyricOwnerByKey = new Map();
    for (const t of tracks) {
      if (!t.lyricPath) continue;
      const lk = sha1(path.resolve(t.lyricPath).toLowerCase());
      if (!lyricOwnerByKey.has(lk)) {
        lyricOwnerByKey.set(lk, `${normalizeText(t.title)}::${canonicalArtistKey(t.artist)}::${durationKey(t.durationMs)}`);
      }
    }
    const rawLyricGroups = buildLyricDuplicateGroups(lyrics, lyricHashByKey, lyricOwnerByKey);
    const lyricGroups = [];
    const artistCopyLyricGroups = [];
    for (const g of rawLyricGroups) {
      if (g.tracks.some((t) => copySet.has(path.resolve(t.path).toLowerCase()))) {
        g.classification = 'artist-copy';
        artistCopyLyricGroups.push(g);
      } else lyricGroups.push(g);
    }
    const exactGroups = groups.filter((g) => g.kind === 'exact').length;
    return {
      generatedAt: Date.now(),
      scannedTracks: tracks.length,
      scannedLyrics: lyrics.length,
      hashedFiles: list.length,
      hashedLyrics: lyrics.length,
      groups,
      exactGroups,
      similarGroups: groups.length - exactGroups,
      removableCount: groups.reduce((sum, g) => sum + Math.max(0, g.tracks.length - 1), 0),
      lyricGroups,
      lyricRemovableCount: lyricGroups.reduce((sum, g) => sum + Math.max(0, g.tracks.length - 1), 0),
      artistCopyGroups,
      artistCopyGroupCount: artistCopyGroups.length,
      artistCopyLyricGroupCount: artistCopyLyricGroups.length,
      artistCopySkipped: artistCopyGroups.reduce((n, g) => n + g.tracks.length, 0)
        + artistCopyLyricGroups.reduce((n, g) => n + g.tracks.length, 0),
      hashErrors: hashErrors.slice(0, 50),
      lyricHashErrors: lyricHashErrors.slice(0, 50),
    };
  }

  function artistCopyFolderBucket(filePath) {
    const resolved = path.resolve(filePath);
    const lower = resolved.toLowerCase();
    let root = null;
    for (const r of db.roots || []) {
      const rp = path.resolve(r.path).replace(/[\\/]+$/, '');
      const rl = rp.toLowerCase();
      if ((lower === rl || lower.startsWith(rl + path.sep)) && (!root || rp.length > root.length)) root = rp;
    }
    const rel = root ? path.relative(root, resolved) : path.basename(resolved);
    const parts = rel.split(path.sep).filter(Boolean);
    return parts.length <= 1 ? '(根目录)' : parts[0].toLowerCase();
  }

  /**
   * Detect copies created by repeated organise runs. For every byte-identical
   * (quick signature) group of an original + artist copies, keep one visible
   * primary file and at most one file per artist folder; everything else is
   * redundant and can be moved to the recycle bin. Copies are not counted as
   * songs and are ignored by organise so they cannot multiply again.
   */
  async function computeArtistCopyCleanupPlan() {
    const tracks = db.tracks.filter((t) => { try { return fs.existsSync(t.path); } catch { return false; } });
    const copySet = new Set((db.artistCopies || []).map((p) => path.resolve(p).toLowerCase()));
    const sizeGroups = new Map();
    for (const t of tracks) {
      const size = Number(t.size) || 0;
      if (size <= 0) continue;
      if (!sizeGroups.has(size)) sizeGroups.set(size, []);
      sizeGroups.get(size).push(t);
    }
    const relevant = [...sizeGroups.values()].filter((list) => list.length > 1
      && list.some((t) => copySet.has(path.resolve(t.path).toLowerCase())));
    const total = relevant.reduce((n, l) => n + l.length, 0);
    let done = 0;
    const groups = [];
    const redundantPaths = [];
    const markCopies = new Set();
    const unmarkCopies = new Set();
    for (const list of relevant) {
      const bySig = new Map();
      for (const t of list) {
        let sig = '';
        try { sig = await quickCopySignature(t.path, Number(t.size) || 0); } catch { sig = ''; }
        if (sig) {
          if (!bySig.has(sig)) bySig.set(sig, []);
          bySig.get(sig).push(t);
        }
        done += 1;
        emitProgress({ kind: 'task', task: 'artist-copy-plan', done, total, current: t.fileName });
        await new Promise((r) => setImmediate(r));
      }
      for (const members of bySig.values()) {
        if (members.length < 2) continue;
        if (!members.some((t) => copySet.has(path.resolve(t.path).toLowerCase()))) continue;
        const buckets = new Map();
        for (const t of members) {
          const b = artistCopyFolderBucket(t.path);
          if (!buckets.has(b)) buckets.set(b, []);
          buckets.get(b).push(t);
        }
        const keep = [];
        for (const bmembers of buckets.values()) {
          const sorted = [...bmembers].sort((a, b) => {
            const ac = copySet.has(path.resolve(a.path).toLowerCase()) ? 1 : 0;
            const bc = copySet.has(path.resolve(b.path).toLowerCase()) ? 1 : 0;
            if (ac !== bc) return ac - bc; // original non-copy first
            const ad = Number(looksLikeConflictCopy(a.fileName)); const bd = Number(looksLikeConflictCopy(b.fileName));
            if (ad !== bd) return ad - bd;
            return a.fileName.length - b.fileName.length || a.path.localeCompare(b.path);
          });
          keep.push(sorted[0]);
        }
        const keepKeys = new Set(keep.map((t) => t.key));
        const primary = keep.find((t) => !copySet.has(path.resolve(t.path).toLowerCase())) || keep[0];
        if (!primary) continue;
        const remove = members.filter((t) => !keepKeys.has(t.key));
        const primaryWasCopy = copySet.has(path.resolve(primary.path).toLowerCase());
        const keptCopyCount = keep.filter((t) => t !== primary && copySet.has(path.resolve(t.path).toLowerCase())).length;
        if (!remove.length && !primaryWasCopy) continue;
        unmarkCopies.add(path.resolve(primary.path).toLowerCase());
        for (const t of keep) {
          if (t === primary) continue;
          markCopies.add(path.resolve(t.path));
        }
        for (const t of remove) redundantPaths.push(t.path);
        groups.push({
          key: primary.key, title: primary.title || primary.fileName, artist: primary.artist || '',
          total: members.length, kept: keep.length, redundant: remove.length,
          primary: path.basename(primary.path),
          folders: [...buckets.keys()],
          keptFiles: keep.map((t) => path.basename(t.path)),
          redundantFiles: remove.slice(0, 10).map((t) => t.fileName),
        });
      }
    }
    groups.sort((a, b) => b.redundant - a.redundant || b.total - a.total || a.title.localeCompare(b.title, 'zh-CN'));
    return {
      scannedTracks: tracks.length,
      copyCount: tracks.filter((t) => copySet.has(path.resolve(t.path).toLowerCase())).length,
      affectedSongs: groups.length,
      totalKept: groups.reduce((n, g) => n + g.kept, 0),
      totalRedundant: redundantPaths.length,
      groups, redundantPaths, markCopies: Array.from(markCopies), unmarkCopies: Array.from(unmarkCopies),
    };
  }

  async function planArtistCopyCleanup() {
    const p = await computeArtistCopyCleanupPlan();
    return {
      scannedTracks: p.scannedTracks, copyCount: p.copyCount, affectedSongs: p.affectedSongs,
      totalKept: p.totalKept, totalRedundant: p.totalRedundant,
      groups: p.groups.slice(0, 80).map((g) => ({ ...g, redundantFiles: g.redundantFiles.slice(0, 6) })),
    };
  }

  async function cleanupRedundantArtistCopies() {
    const p = await computeArtistCopyCleanupPlan();
    if (!p.totalRedundant && !p.unmarkCopies.length) {
      return { trashed: [], failed: [], trashedCount: 0, affectedSongs: 0 };
    }
    const trashed = []; const failed = [];
    for (const filePath of p.redundantPaths) {
      try {
        if (typeof trashItem !== 'function') throw new Error('回收站组件不可用');
        if (!fs.existsSync(filePath)) throw new Error('文件已不存在');
        await trashItem(filePath);
        trashed.push(filePath);
      } catch (err) {
        failed.push({ path: filePath, error: (err && err.message) || String(err) });
      }
    }
    const trashedSet = new Set(trashed.map((x) => path.resolve(x).toLowerCase()));
    const unmarkSet = new Set(p.unmarkCopies);
    let copies = (db.artistCopies || []).filter((x) => {
      const l = path.resolve(x).toLowerCase();
      return !trashedSet.has(l) && !unmarkSet.has(l);
    });
    const copiesLower = new Set(copies.map((x) => path.resolve(x).toLowerCase()));
    for (const x of p.markCopies) {
      const l = path.resolve(x).toLowerCase();
      if (fs.existsSync(x) && !copiesLower.has(l)) { copies.push(x); copiesLower.add(l); }
    }
    db.artistCopies = copies;
    if (trashed.length || p.unmarkCopies.length) {
      persist();
      matchCache = null;
      await scheduleScan();
    }
    return {
      trashed, failed, trashedCount: trashed.length, failedCount: failed.length,
      affectedSongs: p.affectedSongs, totalKept: p.totalKept,
    };
  }

  async function trashFiles(paths) {
    if (!Array.isArray(paths) || !paths.length) throw new Error('没有要移入回收站的文件');
    const managed = new Set([
      ...db.tracks.map((t) => path.resolve(t.path).toLowerCase()),
      ...(db.lyrics || []).map((l) => path.resolve(l.path).toLowerCase()),
    ]);
    const trashed = []; const failed = [];
    for (const raw of paths) {
      if (typeof raw !== 'string') continue;
      const p = path.resolve(raw);
      if (!managed.has(p.toLowerCase())) { failed.push({ path: p, error: '不在本地曲库中，已拒绝操作' }); continue; }
      try {
        if (!fs.existsSync(p)) throw new Error('文件已不存在');
        if (typeof trashItem !== 'function') throw new Error('回收站组件不可用');
        await trashItem(p);
        trashed.push(p);
        db.files = db.files.filter((f) => f.toLowerCase() !== p.toLowerCase());
        db.lyrics = (db.lyrics || []).filter((l) => l.path.toLowerCase() !== p.toLowerCase());
        db.artistCopies = (db.artistCopies || []).filter((c) => path.resolve(c).toLowerCase() !== p.toLowerCase());
      } catch (err) {
        failed.push({ path: p, error: (err && err.message) || String(err) });
      }
    }
    if (trashed.length) {
      persist();
      matchCache = null;
      await scheduleScan();
    }
    return { trashed, failed };
  }

  load();

  return {
    snapshot, addSources, removeRoot, clearSources, rescan, match,
    organize, renamePreview, renameApply, findDuplicates, trashFiles,
    planArtistCopyCleanup, cleanupRedundantArtistCopies,
    analyzeArtists, setArtistDecisions,
    isUnderAnyRoot,
    cancelTask() { if (taskAbort) taskAbort.aborted = true; },
  };
}

module.exports = {
  createLibraryService,
  matchSongs, normalizeText, normalizeArtistTokens, artistsOverlap, isMusicLike,
  classifyParts, computeRenamePlan, buildDuplicateGroups, suggestKeep, qualityScore,
  buildLyricDuplicateGroups, splitExplicitArtistParts, isAmbiguousArtistPart,
  splitAmbiguousArtistPart, formatSummary, sanitizeFileName, ORGANIZE_MODES,
};
