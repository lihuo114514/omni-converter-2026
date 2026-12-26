'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const {
  NcmError,
  isAbortError,
  parseNcmHeader,
  decryptAudio,
  writeAudioTags,
  readAudioInfo,
} = require('./ncm.cjs');
const { friendlyError, resolveDestination } = require('./convert-queue.cjs');

const QUALITY_LEVELS = ['standard', 'higher', 'exhigh', 'lossless', 'hires'];
const AUDIO_EXT = {
  flac: 'flac',
  mp3: 'mp3',
  ogg: 'ogg',
  wav: 'wav',
  m4a: 'm4a',
};

class NeteaseError extends Error {
  constructor(message, code = 'NETEASE_ERROR') {
    super(message);
    this.name = 'NeteaseError';
    this.code = code;
  }
}

function abortError() {
  const e = new Error('已取消');
  e.name = 'AbortError';
  return e;
}

function httpsUrl(url) {
  if (typeof url !== 'string') return '';
  return url.replace(/^http:\/\//i, 'https://');
}

function humanizeApiError(body, fallback = '网易云接口请求失败') {
  const code = body && body.code;
  const raw = (body && (body.message || body.msg)) || fallback;
  if (code === -460) return '网易云触发了环境风控，请稍后再试（-460）';
  if (code === -462) return '操作过于频繁，请稍后再试（-462）';
  if (code === -105) return '当前账号没有这首歌曲的可用权益，可能需要登录或开通会员（-105）';
  if (code === 301 || code === 302) return '登录状态已失效，请重新扫码登录';
  return raw || fallback;
}

function artistsOf(song) {
  const arr = Array.isArray(song.ar) ? song.ar : Array.isArray(song.artists) ? song.artists : [];
  return arr.map((a) => (a && a.name) || '').filter(Boolean);
}

function normalizeSong(song) {
  if (!song || typeof song !== 'object') return null;
  const albumRaw = song.al || song.album || {};
  const album = typeof albumRaw === 'string' ? albumRaw : (albumRaw.name || '');
  const cover = httpsUrl((albumRaw && (albumRaw.picUrl || albumRaw.blurPicUrl || albumRaw.img1v1Url)) || song.picUrl || '');
  const artists = artistsOf(song);
  const duration = Number(song.dt || song.duration || 0);
  const fee = Number(song.fee !== undefined ? song.fee : (song.privilege && song.privilege.fee) || 0);
  const alias = Array.isArray(song.alia) ? song.alia : Array.isArray(song.alias) ? song.alias : [];
  return {
    id: Number(song.id),
    name: String(song.name || '未知歌曲'),
    artist: artists.join(' / ') || '未知歌手',
    album: String(album || ''),
    albumId: Number(albumRaw.id || 0),
    cover,
    durationMs: duration > 0 ? Math.round(duration) : 0,
    fee,
    kind: fee === 1 || fee === 8 ? 'VIP' : fee === 4 ? '付费' : '',
    alias: alias.filter(Boolean).join(' / '),
    publishTime: Number(song.publishTime || albumRaw.publishTime || 0),
  };
}

function formatPublishDate(ms) {
  const n = Number(ms) || 0;
  if (n <= 0) return '';
  const d = new Date(n);
  if (Number.isNaN(d.getTime())) return '';
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function normalizeProfile(p) {
  if (!p) return null;
  const vipType = Number(p.vipType || 0);
  const redVipLevel = Number(p.redVipLevel || 0);
  return {
    userId: Number(p.userId || 0),
    nickname: String(p.nickname || '网易云用户'),
    avatarUrl: httpsUrl(p.avatarUrl || ''),
    vipType,
    redVipLevel,
    vipLabel: vipType > 0 || redVipLevel > 0 ? (redVipLevel >= 1 ? '黑胶会员' : 'VIP') : '',
    signature: String(p.signature || '').slice(0, 120),
  };
}

function normalizePlaylist(p) {
  return {
    id: Number(p.id),
    name: String(p.name || '未命名歌单'),
    cover: httpsUrl(p.coverImgUrl || p.picUrl || ''),
    trackCount: Number(p.trackCount || 0),
    creator: (p.creator && p.creator.nickname) || '',
    creatorId: Number((p.creator && p.creator.userId) || 0),
    subscribed: Boolean(p.subscribed),
    specialType: Number(p.specialType || 0),
  };
}

function normalizeArtist(a) {
  if (!a || typeof a !== 'object') return null;
  const aliases = Array.isArray(a.alias) ? a.alias : Array.isArray(a.alia) ? a.alia : [];
  return {
    id: Number(a.id || 0),
    name: String(a.name || '未知歌手'),
    cover: httpsUrl(a.picUrl || a.img1v1Url || ''),
    alias: aliases.filter(Boolean).join(' / '),
    albumSize: Number(a.albumSize || 0),
    musicSize: Number(a.musicSize || 0),
  };
}

function normalizeAlbum(a) {
  if (!a || typeof a !== 'object') return null;
  const artistList = Array.isArray(a.artists) ? a.artists : [];
  const artistNames = artistList.map((x) => (x && x.name) || '').filter(Boolean);
  const primary = a.artist && typeof a.artist === 'object' ? a.artist : null;
  return {
    id: Number(a.id || 0),
    name: String(a.name || '未命名专辑'),
    cover: httpsUrl(a.picUrl || a.blurPicUrl || ''),
    artist: artistNames.join(' / ') || (primary && primary.name) || '',
    artistId: Number((artistList[0] && artistList[0].id) || (primary && primary.id) || 0),
    trackCount: Number(a.size || a.trackCount || 0),
    publishTime: Number(a.publishTime || 0),
    type: String(a.type || '专辑'),
    company: String(a.company || ''),
  };
}

function qualityLabel(level, type, br) {
  const t = String(type || '').toLowerCase();
  const b = Number(br) || 0;
  const lvl = String(level || '').toLowerCase();
  if (t === 'flac') return lvl === 'hires' || b > 1000000 ? '无损 FLAC' : '无损 FLAC';
  if (t === 'mp3') return `MP3 · ${Math.round(b / 1000) || '320'} kbps`;
  if (t) return `${t.toUpperCase()}${b ? ` · ${Math.round(b / 1000)} kbps` : ''}`;
  if (lvl === 'lossless') return '无损';
  if (lvl === 'hires') return 'Hi-Res';
  return lvl ? lvl.toUpperCase() : '音频';
}

function sanitizeFilename(name) {
  let s = String(name || '未知歌曲')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim();
  if (!s) s = '未知歌曲';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(s)) s = `_${s}`;
  if (s.length > 170) s = s.slice(0, 170).trim();
  return s;
}

function sniffAudioFile(filePath) {
  let buf;
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      buf = Buffer.alloc(16);
      fs.readSync(fd, buf, 0, 16, 0);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
  if (buf.subarray(0, 8).toString('latin1') === 'CTENFDAM') return 'ncm';
  if (buf.subarray(0, 4).toString('latin1') === 'fLaC') return 'flac';
  if (buf.subarray(0, 3).toString('latin1') === 'ID3') return 'mp3';
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return 'mp3';
  if (buf.subarray(0, 4).toString('latin1') === 'OggS') return 'ogg';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF') return 'wav';
  if (buf.length >= 12 && buf.subarray(4, 8).toString('latin1') === 'ftyp') return 'm4a';
  return '';
}

function pickDownloadDestination(dir, fileName, policy, reserved) {
  const base = path.join(dir, fileName);
  const lower = base.toLowerCase();
  const occupied = reserved.has(lower);
  if (policy === 'skip') {
    if (occupied || fs.existsSync(base)) return null;
    return base;
  }
  if (policy === 'overwrite' && !occupied) return base;
  if (!occupied && !fs.existsSync(base)) return base;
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

async function fetchToFile(url, destPath, { signal, expectedSize, onProgress }) {
  let response;
  try {
    response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36',
        Referer: 'https://music.163.com/',
      },
    });
  } catch (err) {
    if (isAbortError(err) || signal.aborted) throw abortError();
    throw new NeteaseError(`无法连接下载服务器：${err.message || err}`, 'NETWORK');
  }
  if (!response.ok) {
    let body = '';
    try { body = (await response.text()).slice(0, 200); } catch { /* ignore */ }
    throw new NeteaseError(`下载服务器返回 HTTP ${response.status}${body ? `（${body.replace(/\s+/g, ' ')}）` : ''}`, 'HTTP_' + response.status);
  }
  if (!response.body) throw new NeteaseError('下载服务器没有返回文件内容', 'EMPTY_RESPONSE');
  const contentLength = Number(response.headers.get('content-length')) || Number(expectedSize) || 0;
  let received = 0;
  const source = Readable.fromWeb(response.body);
  source.on('data', (chunk) => {
    received += chunk.length;
    if (onProgress) onProgress(contentLength > 0 ? Math.min(1, received / contentLength) : 0, received, contentLength);
  });
  const sink = fs.createWriteStream(destPath, { flags: 'wx' });
  await pipeline(source, sink, { signal });
  if (received <= 0) throw new NeteaseError('下载到的文件为空', 'EMPTY_FILE');
  if (contentLength > 0 && received < contentLength) throw new NeteaseError('下载未完成，文件大小不完整', 'PARTIAL_DOWNLOAD');
  return { bytes: received, contentLength };
}

/**
 * NetEase Cloud Music account + discovery + download service.
 * Cookie stays on this machine and is encrypted with the OS keychain (DPAPI)
 * whenever Electron's safeStorage is available.
 */
function createNeteaseService({
  userData,
  settings,
  history,
  safeStorage,
  onDownloadUpdate,
  onSessionChange,
}) {
  const api = require('NeteaseCloudMusicApi');
  const sessionFile = path.join(userData, 'netease-session.json');
  const jar = new Map();
  let profile = null;
  let loggedIn = false;
  let sessionNote = '';

  // -------- session / cookie handling --------
  function cookieString() {
    return Array.from(jar.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
  }

  function mergeCookies(cookies) {
    if (!cookies) return;
    const arr = Array.isArray(cookies) ? cookies : [cookies];
    for (const raw of arr) {
      if (typeof raw !== 'string') continue;
      const head = raw.split(';')[0];
      const sep = head.indexOf('=');
      if (sep <= 0) continue;
      const name = head.slice(0, sep).trim();
      const value = head.slice(sep + 1).trim();
      if (!name || /[\s;]/.test(name)) continue;
      if (!value || /Max-Age=0/i.test(raw)) jar.delete(name);
      else jar.set(name, value);
    }
  }

  function readSessionFile() {
    try {
      if (!fs.existsSync(sessionFile)) return;
      const saved = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
      if (saved && typeof saved === 'object') {
        let cookie = '';
        if (saved.cookieEnc && safeStorage) {
          try { cookie = safeStorage.decryptString(Buffer.from(saved.cookieEnc, 'base64')); }
          catch { cookie = ''; }
        } else if (typeof saved.cookie === 'string') {
          cookie = saved.cookie;
        }
        if (cookie) {
          for (const part of cookie.split(';')) {
            const idx = part.indexOf('=');
            if (idx > 0) jar.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
          }
        }
        profile = saved.profile || null;
        loggedIn = Array.from(jar.keys()).includes('MUSIC_U');
      }
    } catch { /* a corrupt session file simply means logged out */ }
  }

  function persistSession() {
    try {
      fs.mkdirSync(userData, { recursive: true });
      const payload = { version: 1, profile };
      const cookie = cookieString();
      if (safeStorage && safeStorage.isEncryptionAvailable()) {
        payload.cookieEnc = safeStorage.encryptString(cookie).toString('base64');
      } else {
        payload.cookie = cookie;
      }
      const tmp = `${sessionFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, sessionFile);
    } catch { /* do not break login if the session cannot be persisted */ }
  }

  function clearSession() {
    jar.clear();
    profile = null;
    loggedIn = false;
    sessionNote = '';
    try { fs.rmSync(sessionFile, { force: true }); } catch { /* ignore */ }
    try { onSessionChange && onSessionChange(publicSession()); } catch { /* ignore */ }
  }

  function publicSession() {
    return {
      loggedIn: Boolean(loggedIn && jar.has('MUSIC_U')),
      profile: loggedIn ? profile : null,
      note: sessionNote || '',
    };
  }

  function translateError(err) {
    if (err instanceof NeteaseError) return err;
    if (err && err.body) {
      return new NeteaseError(humanizeApiError(err.body), err.body.code || err.status || 'NETEASE_ERROR');
    }
    if (err && err.code === 'ABORT_ERR') return abortError();
    return new NeteaseError(err && err.message ? err.message : '网易云接口暂时不可用', 'NETWORK');
  }

  async function awaitApi(promise) {
    try {
      const r = await promise;
      if (r && r.cookie) mergeCookies(r.cookie);
      return (r && r.body) || {};
    } catch (err) {
      if (err && err.cookie) mergeCookies(err.cookie);
      throw translateError(err);
    }
  }

  function accountFromBody(body) {
    if (!body || !body.account || !body.profile) return null;
    return normalizeProfile(body.profile);
  }

  async function refreshAccount() {
    if (!jar.has('MUSIC_U')) {
      loggedIn = false;
      profile = null;
      return publicSession();
    }
    try {
      const body = await awaitApi(api.user_account({ cookie: cookieString() }));
      const p = accountFromBody(body);
      if (p) {
        profile = p;
        loggedIn = true;
        sessionNote = '';
        persistSession();
      } else {
        // The cookie is no longer valid.
        clearSession();
      }
    } catch (err) {
      // Offline: keep the cached identity rather than kicking the user out.
      loggedIn = true;
      sessionNote = err instanceof NeteaseError ? err.message : '网络不可用，暂时无法校验登录状态';
    }
    return publicSession();
  }

  // -------- login (QR code) --------
  async function qrCreate() {
    const keyBody = await awaitApi(api.login_qr_key({}));
    const key = keyBody && keyBody.data && keyBody.data.unikey;
    if (!key) throw new NeteaseError(humanizeApiError(keyBody, '无法获取登录二维码'), 'QR_KEY');
    const qrBody = await awaitApi(api.login_qr_create({ key, qrimg: true }));
    const data = (qrBody && qrBody.data) || {};
    if (!data.qrimg) throw new NeteaseError('二维码生成失败，请重试', 'QR_CREATE');
    return { key, qrDataUrl: data.qrimg, qrUrl: data.qrurl || `https://music.163.com/login?codekey=${key}` };
  }

  async function qrCheck(key) {
    if (!key) return { code: 801, message: '等待扫码' };
    let body;
    try {
      body = await awaitApi(api.login_qr_check({ key, type: 3, cookie: cookieString() }));
    } catch (err) {
      return { code: 801, transient: true, message: '网络波动，正在重试…' };
    }
    const code = Number(body.code || 801);
    if (code === 803) {
      loggedIn = jar.has('MUSIC_U');
      if (!loggedIn) {
        // Some responses only include cookies on the returned cookie list; mergeCookies already ran.
        loggedIn = jar.has('MUSIC_U');
      }
      if (!loggedIn) return { code: 801, transient: true, message: '登录凭证尚未到达，正在重试…' };
      try {
        const acc = await awaitApi(api.user_account({ cookie: cookieString() }));
        profile = accountFromBody(acc) || profile || { userId: 0, nickname: '网易云用户', avatarUrl: '', vipType: 0, vipLabel: '', signature: '' };
      } catch {
        profile = profile || { userId: 0, nickname: '网易云用户', avatarUrl: '', vipType: 0, vipLabel: '', signature: '' };
      }
      sessionNote = '';
      persistSession();
      try { onSessionChange && onSessionChange(publicSession()); } catch { /* ignore */ }
      return { code: 803, message: '登录成功', profile, session: publicSession() };
    }
    if (code === 800) return { code: 800, message: '二维码已过期，请点击刷新' };
    if (code === 802) return { code: 802, message: '已扫码，请在手机上确认登录' };
    return { code: 801, message: (body && body.message) || '请使用网易云音乐 App 扫码登录' };
  }

  async function logout() {
    clearSession();
    return publicSession();
  }

  async function getSession({ refresh = true } = {}) {
    if (refresh) return refreshAccount();
    return publicSession();
  }

  // -------- discovery --------
  async function search(keywords, { limit = 30, offset = 0 } = {}) {
    const kw = String(keywords || '').trim();
    if (!kw) return { songs: [], total: 0, hasMore: false };
    const body = await awaitApi(api.cloudsearch({
      keywords: kw,
      type: 1,
      limit: Math.max(1, Math.min(50, Number(limit) || 30)),
      offset: Math.max(0, Number(offset) || 0),
      cookie: cookieString(),
    }));
    if (Number(body.code) !== 200) throw new NeteaseError(humanizeApiError(body), 'SEARCH');
    const result = body.result || {};
    const songs = (result.songs || []).map(normalizeSong).filter(Boolean);
    const total = Number(result.songCount || songs.length);
    const off = Math.max(0, Number(offset) || 0);
    return { songs, total, hasMore: off + songs.length < total };
  }

  // Lightweight legacy search endpoint used for large lyric batches. It has a
  // much friendlier rate limit than cloudsearch (which starts returning
  // "操作过于频繁" after roughly 30 rapid requests).
  async function searchLyricsCandidates(keywords, { limit = 8, offset = 0 } = {}) {
    const kw = String(keywords || '').trim();
    if (!kw) return { songs: [], total: 0, hasMore: false };
    const body = await awaitApi(api.search({
      keywords: kw, type: 1,
      limit: Math.max(1, Math.min(20, Number(limit) || 8)),
      offset: Math.max(0, Number(offset) || 0), cookie: cookieString(),
    }));
    if (Number(body.code) !== 200) throw new NeteaseError(humanizeApiError(body, '搜索歌词候选失败'), 'SEARCH_LYRICS');
    const result = body.result || {};
    const songs = (result.songs || []).map(normalizeSong).filter(Boolean);
    const total = Number(result.songCount || songs.length);
    const off = Math.max(0, Number(offset) || 0);
    return { songs, total, hasMore: off + songs.length < total };
  }

  async function searchArtists(keywords, { limit = 30, offset = 0 } = {}) {
    const kw = String(keywords || '').trim();
    if (!kw) return { artists: [], total: 0, hasMore: false };
    const body = await awaitApi(api.cloudsearch({
      keywords: kw, type: 100,
      limit: Math.max(1, Math.min(50, Number(limit) || 30)),
      offset: Math.max(0, Number(offset) || 0), cookie: cookieString(),
    }));
    if (Number(body.code) !== 200) throw new NeteaseError(humanizeApiError(body), 'SEARCH_ARTISTS');
    const result = body.result || {};
    const artists = (result.artists || []).map(normalizeArtist).filter(Boolean);
    const total = Number(result.artistCount || artists.length);
    const off = Math.max(0, Number(offset) || 0);
    return { artists, total, hasMore: off + artists.length < total };
  }

  async function searchAlbums(keywords, { limit = 30, offset = 0 } = {}) {
    const kw = String(keywords || '').trim();
    if (!kw) return { albums: [], total: 0, hasMore: false };
    const body = await awaitApi(api.cloudsearch({
      keywords: kw, type: 10,
      limit: Math.max(1, Math.min(50, Number(limit) || 30)),
      offset: Math.max(0, Number(offset) || 0), cookie: cookieString(),
    }));
    if (Number(body.code) !== 200) throw new NeteaseError(humanizeApiError(body), 'SEARCH_ALBUMS');
    const result = body.result || {};
    const albums = (result.albums || []).map(normalizeAlbum).filter(Boolean);
    const total = Number(result.albumCount || albums.length);
    const off = Math.max(0, Number(offset) || 0);
    return { albums, total, hasMore: off + albums.length < total };
  }

  async function getArtistSongs(id, { limit = 50, offset = 0 } = {}) {
    const artistId = Number(id);
    if (!Number.isInteger(artistId) || artistId <= 0) throw new NeteaseError('无效的歌手 ID', 'BAD_ARTIST');
    const body = await awaitApi(api.artist_songs({
      id: artistId, limit: Math.max(1, Math.min(100, Number(limit) || 50)),
      offset: Math.max(0, Number(offset) || 0), cookie: cookieString(),
    }));
    if (!Array.isArray(body.songs)) throw new NeteaseError(humanizeApiError(body, '获取歌手歌曲失败'), 'ARTIST_SONGS');
    const songs = body.songs.map(normalizeSong).filter(Boolean);
    return { songs, total: Number(body.total) || songs.length, hasMore: Boolean(body.more) };
  }

  async function getArtistAlbums(id, { limit = 30, offset = 0 } = {}) {
    const artistId = Number(id);
    if (!Number.isInteger(artistId) || artistId <= 0) throw new NeteaseError('无效的歌手 ID', 'BAD_ARTIST');
    const body = await awaitApi(api.artist_album({
      id: artistId, limit: Math.max(1, Math.min(100, Number(limit) || 30)),
      offset: Math.max(0, Number(offset) || 0), cookie: cookieString(),
    }));
    if (!Array.isArray(body.hotAlbums)) throw new NeteaseError(humanizeApiError(body, '获取歌手专辑失败'), 'ARTIST_ALBUMS');
    const albums = body.hotAlbums.map(normalizeAlbum).filter(Boolean);
    return { albums, total: Number(body.artist && body.artist.albumSize) || albums.length, hasMore: Boolean(body.more) };
  }

  async function getAlbumDetails(id) {
    const albumId = Number(id);
    if (!Number.isInteger(albumId) || albumId <= 0) throw new NeteaseError('无效的专辑 ID', 'BAD_ALBUM');
    const body = await awaitApi(api.album({ id: albumId, cookie: cookieString() }));
    if (!body.album || !Array.isArray(body.songs)) throw new NeteaseError(humanizeApiError(body, '获取专辑歌曲失败'), 'ALBUM_DETAILS');
    return { album: normalizeAlbum(body.album), songs: body.songs.map(normalizeSong).filter(Boolean) };
  }

  async function getReleaseDate(songId, albumId = 0) {
    let publishTime = 0; let source = ''; let aid = Number(albumId) || 0;
    const sid = Number(songId) || 0;
    if (sid > 0) {
      try {
        const body = await awaitApi(api.song_detail({ ids: String(sid), cookie: cookieString() }));
        const s = Array.isArray(body.songs) ? body.songs[0] : null;
        if (s) {
          publishTime = Number(s.publishTime || 0) || Number((s.al && s.al.publishTime) || 0);
          if (publishTime) source = 'song';
          if (!aid && s.al && s.al.id) aid = Number(s.al.id) || 0;
        }
      } catch { /* fall through to album detail */ }
    }
    if (!publishTime && aid > 0) {
      try {
        const body = await awaitApi(api.album({ id: aid, cookie: cookieString() }));
        publishTime = Number(body.album && body.album.publishTime) || 0;
        if (publishTime) source = 'album';
      } catch { /* no release date available */ }
    }
    return { date: formatPublishDate(publishTime), publishTime, source };
  }

  async function getLyrics(songId) {
    const sid = Number(songId) || 0;
    if (sid <= 0) throw new NeteaseError('无效的歌曲 ID', 'BAD_SONG');
    const body = await awaitApi(api.lyric({ id: sid, cookie: cookieString() }));
    const lyric = String((body.lrc && body.lrc.lyric) || (body.klyric && body.klyric.lyric) || '');
    const translation = String((body.tlyric && body.tlyric.lyric) || '');
    return { lyric, translation, hasTranslation: Boolean(translation.trim()), code: Number(body.code) || 0 };
  }

  async function getPlaylists() {
    if (!loggedIn || !profile) throw new NeteaseError('请先登录网易云音乐', 'NOT_LOGGED_IN');
    const body = await awaitApi(api.user_playlist({
      uid: profile.userId,
      limit: 1000,
      offset: 0,
      cookie: cookieString(),
    }));
    if (!Array.isArray(body.playlist)) {
      if (body.code === 301 || body.code === 302) {
        clearSession();
        throw new NeteaseError('登录状态已失效，请重新扫码登录', 'AUTH');
      }
      throw new NeteaseError(humanizeApiError(body, '获取歌单失败'), 'PLAYLIST');
    }
    return body.playlist.map(normalizePlaylist);
  }

  async function getUser(uid) {
    const id = Number(uid);
    if (!Number.isInteger(id) || id <= 0) throw new NeteaseError('请输入正确的网易云用户数字 ID', 'BAD_UID');
    const detail = await awaitApi(api.user_detail({ uid: id, cookie: cookieString() }));
    const rawProfile = detail && detail.profile;
    if (!rawProfile) throw new NeteaseError('没有找到这个网易云用户，请检查用户 ID 是否正确', 'USER_NOT_FOUND');
    const profile = normalizeProfile(rawProfile);
    const playlistBody = await awaitApi(api.user_playlist({ uid: id, limit: 1000, offset: 0, cookie: cookieString() }));
    if (!Array.isArray(playlistBody.playlist)) {
      throw new NeteaseError(humanizeApiError(playlistBody, '获取该用户的公开歌单失败'), 'USER_PLAYLISTS');
    }
    // Only public playlists are returned for other users by the NetEase API.
    return { profile, playlists: playlistBody.playlist.map(normalizePlaylist) };
  }

  async function getPlaylistTracks(playlistId, { limit = 100, offset = 0 } = {}) {
    const body = await awaitApi(api.playlist_track_all({
      id: playlistId,
      limit: Math.max(1, Math.min(1000, Number(limit) || 100)),
      offset: Math.max(0, Number(offset) || 0),
      cookie: cookieString(),
    }));
    if (!Array.isArray(body.songs)) throw new NeteaseError(humanizeApiError(body, '获取歌单歌曲失败'), 'PLAYLIST_TRACKS');
    return { songs: body.songs.map(normalizeSong).filter(Boolean) };
  }

  // -------- download queue --------
  let dlState = {
    jobId: null,
    status: 'idle',
    cancelling: false,
    total: 0,
    completed: 0,
    failed: 0,
    skipped: 0,
    cancelled: 0,
    progress: 0,
    startedAt: 0,
    finishedAt: 0,
    items: {},
  };
  let dlController = null;
  let dlPromise = null;
  let dlReserved = new Set();
  const dlTemps = new Set();
  let dlEmitTimer = null;
  let dlLastEmit = 0;

  function dlSnapshot() {
    return JSON.parse(JSON.stringify(dlState));
  }
  function dlProgress() {
    if (!dlState.total) return 0;
    let sum = 0;
    for (const item of Object.values(dlState.items)) {
      if (item.status === 'success' || item.status === 'failed' || item.status === 'skipped' || item.status === 'cancelled') sum += 1;
      else sum += Math.max(0, Math.min(0.99, item.progress || 0));
    }
    return Math.min(1, sum / dlState.total);
  }
  function dlPushNow() {
    dlState.progress = dlProgress();
    try { onDownloadUpdate(dlSnapshot()); } catch { /* ignore */ }
  }
  function dlPushThrottled() {
    const now = Date.now();
    const wait = 70 - (now - dlLastEmit);
    if (wait <= 0) { dlLastEmit = now; dlPushNow(); return; }
    if (dlEmitTimer) return;
    dlEmitTimer = setTimeout(() => {
      dlEmitTimer = null;
      dlLastEmit = Date.now();
      dlPushNow();
    }, wait);
  }

  function dlIsBusy() {
    return dlState.status === 'running';
  }

  function startDownload(tracks) {
    if (dlIsBusy()) throw new Error('已有下载任务正在进行，请等待完成或取消后再试');
    if (!Array.isArray(tracks) || !tracks.length) throw new Error('请先勾选要下载的歌曲');
    const opts = settings.get();
    const downloadDir = opts.downloadDir;
    if (!downloadDir) throw new Error('请先在设置中选择下载目录');
    try { fs.mkdirSync(downloadDir, { recursive: true }); }
    catch (err) { throw new Error(`无法创建下载目录：${friendlyError(err)}`); }
    const quality = QUALITY_LEVELS.includes(opts.quality) ? opts.quality : 'lossless';
    const jobId = crypto.randomUUID();
    const items = {};
    const clean = [];
    for (const t of tracks) {
      const id = Number(t && t.id);
      if (!Number.isFinite(id) || id <= 0) continue;
      const key = String(id);
      if (items[key]) continue;
      const song = {
        id,
        name: String(t.name || '未知歌曲').slice(0, 300),
        artist: String(t.artist || '未知歌手').slice(0, 300),
        album: String(t.album || '').slice(0, 300),
        durationMs: Number(t.durationMs) || 0,
        cover: typeof t.cover === 'string' ? t.cover.slice(0, 500) : '',
      };
      items[key] = {
        key,
        ...song,
        status: 'queued',
        stage: 'queued',
        progress: 0,
        outputPath: '',
        format: '',
        quality: '',
        bytes: 0,
        error: '',
        warning: '',
        elapsedMs: 0,
        audio: null,
      };
      clean.push(song);
    }
    if (!clean.length) throw new Error('请先勾选要下载的歌曲');
    dlReserved = new Set();
    dlController = new AbortController();
    dlState = {
      jobId,
      status: 'running',
      cancelling: false,
      total: clean.length,
      completed: 0,
      failed: 0,
      skipped: 0,
      cancelled: 0,
      progress: 0,
      startedAt: Date.now(),
      finishedAt: 0,
      items,
    };
    dlLastEmit = Date.now();
    if (dlEmitTimer) { clearTimeout(dlEmitTimer); dlEmitTimer = null; }
    dlPushNow();
    dlPromise = runDownloadJob(clean, {
      quality,
      decode: opts.downloadDecode !== false,
      conflictPolicy: opts.conflictPolicy || 'rename',
      concurrency: Math.max(1, Math.min(4, Number(opts.downloadConcurrency) || 2)),
      downloadDir,
    }, jobId).catch((err) => {
      for (const it of Object.values(dlState.items)) {
        if (it.status === 'queued' || it.status === 'working') {
          it.status = 'failed';
          it.error = friendlyError(err);
          it.stage = 'done';
        }
      }
      dlState.failed = Object.values(dlState.items).filter((x) => x.status === 'failed').length;
      dlState.status = 'completed';
      dlState.finishedAt = Date.now();
      dlPushNow();
    });
    return { jobId };
  }

  async function runDownloadJob(tracks, opts, jobId) {
    const signal = dlController.signal;
    let cursor = 0;
    const workers = [];
    for (let w = 0; w < Math.min(opts.concurrency, tracks.length); w += 1) {
      workers.push((async () => {
        for (;;) {
          if (signal.aborted) break;
          const index = cursor;
          cursor += 1;
          if (index >= tracks.length) break;
          await downloadOne(tracks[index], dlState.items[String(tracks[index].id)], opts, signal);
        }
      })());
    }
    await Promise.all(workers);
    for (const item of Object.values(dlState.items)) {
      if (item.status === 'queued') {
        item.status = 'cancelled';
        item.stage = 'done';
        item.error = '已取消';
        dlState.cancelled += 1;
      }
    }
    dlState.status = signal.aborted ? 'cancelled' : 'completed';
    dlState.cancelling = false;
    dlState.finishedAt = Date.now();
    dlReserved.clear();
    if (dlEmitTimer) { clearTimeout(dlEmitTimer); dlEmitTimer = null; }
    dlLastEmit = Date.now();
    if (dlState.jobId === jobId) dlPushNow();
  }

  function addDownloadHistory(task, status) {
    if (!history) return;
    try {
      history.add({
        action: 'download',
        status,
        title: task.name,
        artist: task.artist,
        format: task.format || '',
        sourcePath: '',
        outputPath: task.outputPath || '',
        size: task.bytes || 0,
        elapsedMs: task.elapsedMs || 0,
        error: task.error || '',
        warning: task.warning || '',
        quality: task.quality || '',
        songId: task.id,
      });
    } catch { /* ignore */ }
  }

  async function resolveSongUrl(id, level, signal) {
    if (!jar.has('MUSIC_U')) {
      // anonymous player URL still works; it simply is limited to lower quality
    }
    if (loggedIn) {
      try {
        const body = await awaitApi(api.song_download_url_v1({ id, level, crypto: 'api', cookie: cookieString() }));
        const d = body && body.data;
        if (d && d.url) return { ...d, source: 'download' };
      } catch { /* fall through to the player URL */ }
    }
    const body = await awaitApi(api.song_url_v1({ id, level, crypto: 'api', cookie: cookieString() }));
    if (signal && signal.aborted) throw abortError();
    const d = Array.isArray(body.data) ? body.data[0] : body.data;
    if (d && d.url) return { ...d, source: 'player' };
    const code = d && d.code;
    let message = '没有获取到下载地址（可能是版权受限、需要 VIP 或该地区不可用）';
    if (code === -105) message = '当前账号没有这首歌曲的可用下载权益，已跳过（可能需要 VIP 或购买）';
    else if (code === -460) message = humanizeApiError({ code: -460 });
    else if (typeof body.message === 'string' && body.message) message = body.message;
    throw new NeteaseError(message, 'NO_URL');
  }

  async function downloadOne(track, task, opts, signal) {
    const started = Date.now();
    let temp = null;
    let tempOut = null;
    let dest = null;
    let reservedAdded = false;
    let moved = false;
    try {
      task.status = 'working';
      task.stage = 'resolving';
      task.progress = 0.02;
      dlPushThrottled();

      const d = await resolveSongUrl(track.id, opts.quality, signal);
      if (signal.aborted) throw abortError();
      if (d.freeTrialInfo) throw new NeteaseError('当前账号只能试听这首歌的片段，未下载。请确认已登录且账号拥有完整播放权益', 'TRIAL_ONLY');
      task.stage = 'downloading';
      task.progress = 0.05;
      task.requestedQuality = qualityLabel(opts.quality, '', 0);
      dlPushThrottled();

      temp = path.join(opts.downloadDir, `.omni-dl-${dlState.jobId}-${track.id}-${crypto.randomBytes(3).toString('hex')}.part`);
      dlTemps.add(temp);
      await fetchToFile(d.url, temp, {
        signal,
        expectedSize: d.size,
        onProgress: (p) => {
          task.progress = 0.05 + (p || 0) * 0.68;
          dlPushThrottled();
        },
      });
      if (signal.aborted) throw abortError();
      task.stage = 'processing';
      task.progress = 0.78;
      dlPushThrottled();

      const sniffed = sniffAudioFile(temp);
      const warnings = [];
      const actualType = String(d.type || '').toLowerCase();
      const actualLabel = qualityLabel(d.level, actualType || sniffed, d.br);
      task.quality = actualLabel;
      const requestedLvl = opts.quality;
      if (d.level && requestedLvl && d.level !== requestedLvl) {
        warnings.push(`请求 ${requestedLvl}，账号实际返回 ${d.level}`);
      }

      let finalFormat = sniffed || AUDIO_EXT[actualType] || 'mp3';
      const baseName = sanitizeFilename(`${track.artist.replace(/ \/ /g, '、')} - ${track.name}`);
      let audioInfo = null;

      if (sniffed === 'ncm') {
        const h = parseNcmHeader(temp);
        if (opts.decode) {
          finalFormat = h.format === 'mp3' ? 'mp3' : 'flac';
          const ncmBase = sanitizeFilename(`${h.artist ? `${h.artist.replace(/ \/ /g, '、')} - ` : ''}${h.title || track.name}`);
          dest = pickDownloadDestination(opts.downloadDir, `${ncmBase}.${finalFormat}`, opts.conflictPolicy, dlReserved);
          if (!dest) {
            await cleanupDownloadTemp(temp); temp = null;
            task.status = 'skipped'; task.stage = 'done'; task.progress = 1;
            task.warning = '目标文件已存在，已按“跳过”策略保留现有文件';
            task.error = '';
            dlState.skipped += 1;
            task.elapsedMs = Date.now() - started;
            addDownloadHistory(task, 'skipped');
            return;
          }
          dlReserved.add(dest.toLowerCase()); reservedAdded = true;
          tempOut = path.join(opts.downloadDir, `.omni-dl-decoded-${crypto.randomBytes(5).toString('hex')}.tmp.${finalFormat}`);
          dlTemps.add(tempOut);
          await decryptAudio(h, tempOut, {
            signal,
            onProgress: (p) => { task.progress = 0.8 + p * 0.12; dlPushThrottled(); },
          });
          writeAudioTags(tempOut, {
            title: h.title,
            artist: h.artist,
            album: h.album,
            cover: h.cover && h.cover.data ? { data: h.cover.data, mime: h.cover.mime } : null,
          });
          audioInfo = readAudioInfo(tempOut);
          if (!audioInfo) throw new NcmError('解密后的音频无法读取，输出可能已损坏', 'BAD_AUDIO');
          if (fs.existsSync(dest)) {
            if (opts.conflictPolicy === 'overwrite') await fsp.rm(dest, { force: true });
            else throw new NcmError('目标文件已存在，请重试', 'DEST_CONFLICT');
          }
          await fsp.rename(tempOut, dest);
          dlTemps.delete(tempOut); tempOut = null; moved = true;
          await cleanupDownloadTemp(temp); temp = null;
          warnings.push('下载到的是加密 NCM，已自动解码');
          if (!d.type || !d.level) {
            task.quality = finalFormat === 'flac'
              ? '无损 FLAC'
              : `MP3${audioInfo.bitrate ? ` · ${Math.round(audioInfo.bitrate / 1000)} kbps` : ''}`;
          }
        } else {
          finalFormat = 'ncm';
          dest = pickDownloadDestination(opts.downloadDir, `${baseName}.ncm`, opts.conflictPolicy, dlReserved);
          if (!dest) {
            await cleanupDownloadTemp(temp); temp = null;
            task.status = 'skipped'; task.stage = 'done'; task.progress = 1;
            task.warning = '目标文件已存在，已按“跳过”策略保留现有文件';
            dlState.skipped += 1;
            task.elapsedMs = Date.now() - started;
            addDownloadHistory(task, 'skipped');
            return;
          }
          dlReserved.add(dest.toLowerCase()); reservedAdded = true;
          await moveDownloadFile(temp, dest, opts.conflictPolicy);
          dlTemps.delete(temp); temp = null; moved = true;
          warnings.push('已按设置保留为加密 NCM，未解码');
        }
      } else {
        const ext = AUDIO_EXT[sniffed] || AUDIO_EXT[actualType] || 'mp3';
        if (sniffed === '' && actualType === 'flac') finalFormat = 'flac';
        else finalFormat = ext;
        dest = pickDownloadDestination(opts.downloadDir, `${baseName}.${finalFormat}`, opts.conflictPolicy, dlReserved);
        if (!dest) {
          await cleanupDownloadTemp(temp); temp = null;
          task.status = 'skipped'; task.stage = 'done'; task.progress = 1;
          task.warning = '目标文件已存在，已按“跳过”策略保留现有文件';
          dlState.skipped += 1;
          task.elapsedMs = Date.now() - started;
          addDownloadHistory(task, 'skipped');
          return;
        }
        dlReserved.add(dest.toLowerCase()); reservedAdded = true;
        await moveDownloadFile(temp, dest, opts.conflictPolicy);
        dlTemps.delete(temp); temp = null; moved = true;
        audioInfo = readAudioInfo(dest);
      }

      if (moved && dest) {
        task.outputPath = dest;
        try { task.bytes = fs.statSync(dest).size; } catch { task.bytes = 0; }
      }
      task.format = finalFormat;
      task.audio = audioInfo ? {
        durationMs: audioInfo.durationMs,
        sampleRate: audioInfo.sampleRate,
        channels: audioInfo.channels,
        bitsPerSample: audioInfo.bitsPerSample,
        bitrate: audioInfo.bitrate,
        fileSize: audioInfo.fileSize,
        container: audioInfo.container,
      } : null;
      task.warning = warnings.join('；');
      task.error = '';
      task.status = 'success';
      task.stage = 'done';
      task.progress = 1;
      dlState.completed += 1;
      task.elapsedMs = Date.now() - started;
      addDownloadHistory(task, 'success');
    } catch (err) {
      if (temp) { await cleanupDownloadTemp(temp); dlTemps.delete(temp); }
      if (tempOut) { await cleanupDownloadTemp(tempOut); dlTemps.delete(tempOut); }
      if (moved && dest) { try { await fsp.rm(dest, { force: true }); } catch { /* ignore */ } }
      if (reservedAdded && dest && !moved) dlReserved.delete(dest.toLowerCase());
      if (signal.aborted || isAbortError(err)) {
        task.status = 'cancelled';
        task.stage = 'done';
        task.error = '已取消';
        dlState.cancelled += 1;
      } else {
        task.status = 'failed';
        task.stage = 'done';
        task.error = err instanceof NeteaseError ? err.message : friendlyError(err);
        dlState.failed += 1;
        task.elapsedMs = Date.now() - started;
        addDownloadHistory(task, 'failed');
      }
    } finally {
      task.elapsedMs = task.elapsedMs || Date.now() - started;
      if (dlState.jobId) dlPushThrottled();
    }
  }

  async function cleanupDownloadTemp(p) {
    try { await fsp.rm(p, { force: true }); } catch { /* ignore */ }
  }

  async function moveDownloadFile(temp, dest, policy) {
    if (fs.existsSync(dest)) {
      if (policy === 'overwrite') await fsp.rm(dest, { force: true });
      else throw new NcmError('目标文件已存在，请重试', 'DEST_CONFLICT');
    }
    await fsp.rename(temp, dest);
  }

  function cancelDownload(jobId) {
    if (!dlController || dlState.status !== 'running') return false;
    if (jobId && jobId !== dlState.jobId) return false;
    if (!dlState.cancelling) { dlState.cancelling = true; dlPushNow(); }
    dlController.abort();
    return true;
  }

  function cleanupDownloadTempsSync() {
    for (const p of dlTemps) { try { fs.rmSync(p, { force: true }); } catch { /* ignore */ } }
    dlTemps.clear();
  }

  readSessionFile();

  return {
    NeteaseError,
    getSession,
    qrCreate,
    qrCheck,
    logout,
    search,
    searchLyricsCandidates,
    searchArtists,
    searchAlbums,
    getArtistSongs,
    getArtistAlbums,
    getAlbumDetails,
    getReleaseDate,
    getLyrics,
    getPlaylists,
    getUser,
    getPlaylistTracks,
    startDownload,
    cancelDownload,
    getDownloadState: () => dlSnapshot(),
    isDownloading: dlIsBusy,
    waitForDownloads: () => dlPromise || Promise.resolve(),
    cleanupDownloadTempsSync,
    QUALITY_LEVELS,
  };
}

module.exports = { createNeteaseService, qualityLabel, normalizeSong, sanitizeFilename, sniffAudioFile, NeteaseError };
