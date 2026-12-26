'use strict';

const {
  app, BrowserWindow, ipcMain, dialog, shell, protocol, Menu,
  safeStorage, nativeTheme, screen,
} = require('electron');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const { Readable } = require('node:stream');

const APP_NAME = '万能格式转换至尊王 V1.3.2 绿色专业版 简体中文专业增强版';
const E2E = process.env.OMNI_E2E === '1';
try { app.setName(APP_NAME); } catch { /* package productName is used when packaged */ }

if (process.env.OMNI_USER_DATA) {
  try { fs.mkdirSync(process.env.OMNI_USER_DATA, { recursive: true }); } catch { /* ignore */ }
  app.setPath('userData', process.env.OMNI_USER_DATA);
} else {
  const dataDir = path.join(app.getPath('appData'), 'OmniConverter2026');
  try { fs.mkdirSync(dataDir, { recursive: true }); } catch { /* ignore */ }
  app.setPath('userData', dataDir);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  bootstrap();
}

let mainWindow = null;
let settingsStore = null;
let historyStore = null;
let queue = null;
let netease = null;
let library = null;
let ai = null;
let aiAbort = null;
let mediaTools = null;
let folderWatcher = null;
let undoStore = null;
let updater = null;
let discoveryJob = null;
let forceClosing = false;

function bootstrap() {
  protocol.registerSchemesAsPrivileged([{
    scheme: 'omni-media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true },
  }]);

  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(onReady).catch((err) => {
    dialog.showErrorBox('启动失败', String(err && err.stack ? err.stack : err));
    app.quit();
  });

  app.on('window-all-closed', () => { app.quit(); });
}

function safeSend(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
    try { mainWindow.webContents.send(channel, payload); } catch { /* ignore */ }
  }
}

function okResult(data) { return { __omniResult: true, ok: true, data }; }
function errResult(err) {
  let message = err && err.message ? String(err.message) : String(err);
  message = message.replace(/^Error invoking remote method '[^']+':\s*/i, '').replace(/^Error:\s*/i, '');
  return { __omniResult: true, ok: false, error: message };
}
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try { return okResult(await fn(event, ...args)); }
    catch (err) { return errResult(err); }
  });
}

const e2eState = { dirs: [], files: [] };
function initE2eQueues() {
  if (!E2E) return;
  try { e2eState.dirs = JSON.parse(process.env.OMNI_E2E_PICK_DIRS || '[]'); } catch { e2eState.dirs = []; }
  try { e2eState.files = JSON.parse(process.env.OMNI_E2E_PICK_FILES || '[]'); } catch { e2eState.files = []; }
}

const MIME = {
  '.flac': 'audio/flac',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.lrc': 'text/plain; charset=utf-8',
};

function registerMediaProtocol() {
  protocol.handle('omni-media', async (request) => {
    try {
      const u = new URL(request.url);
      if (u.hostname !== 'audio') return new Response('Not found', { status: 404 });
      const filePath = u.searchParams.get('path');
      if (!filePath) return new Response('Bad request', { status: 400 });
      const stat = await fsp.stat(filePath);
      if (!stat.isFile()) return new Response('Not found', { status: 404 });
      const total = stat.size;
      const mime = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
      const baseHeaders = {
        'Content-Type': mime,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
      };
      const range = request.headers.get('range');
      if (range) {
        const m = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
        if (!m) return new Response('Range not satisfiable', { status: 416, headers: { 'Content-Range': `bytes */${total}` } });
        let start;
        let end;
        if (m[1] === '' && m[2] !== '') {
          const suffix = Number(m[2]);
          start = Math.max(0, total - suffix);
          end = total - 1;
        } else {
          start = Number(m[1]);
          end = m[2] === '' ? total - 1 : Number(m[2]);
        }
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
          return new Response('Range not satisfiable', { status: 416, headers: { 'Content-Range': `bytes */${total}` } });
        }
        end = Math.min(end, total - 1);
        const headers = {
          ...baseHeaders,
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Content-Length': String(end - start + 1),
        };
        if (request.method === 'HEAD') return new Response(null, { status: 206, headers });
        const stream = Readable.toWeb(fs.createReadStream(filePath, { start, end }));
        return new Response(stream, { status: 206, headers });
      }
      const headers = { ...baseHeaders, 'Content-Length': String(total) };
      if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
      const stream = Readable.toWeb(fs.createReadStream(filePath));
      return new Response(stream, { status: 200, headers });
    } catch (err) {
      return new Response(`Not found: ${err && err.message ? err.message : ''}`, { status: 404 });
    }
  });
}

function registerIpc() {
  const metadataFill = require('./metadata-fill.cjs');
  const ncmMod = require('./ncm.cjs');
  const aiMod = require('./ai.cjs');
  const tagBackup = metadataFill.makeTagBackupStore(app.getPath('userData'));

  // ---------- app / window ----------
  handle('app:info', () => ({
    name: APP_NAME,
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    userData: app.getPath('userData'),
    defaultDownloadDir: path.join(app.getPath('music'), '全能转换王下载'),
    defaultOrganizeDir: path.join(app.getPath('music'), '全能转换王整理'),
  }));
  handle('app:openDataDir', async () => {
    if (E2E) return true;
    const err = await shell.openPath(app.getPath('userData'));
    if (err) throw new Error(err);
    return true;
  });
  handle('app:clearCoverCache', async () => {
    const dir = path.join(app.getPath('userData'), 'cover-cache');
    try {
      const names = await fsp.readdir(dir);
      await Promise.all(names.map((n) => fsp.rm(path.join(dir, n), { force: true }).catch(() => {})));
    } catch { /* ignore */ }
    return true;
  });
  handle('window:minimize', () => { if (mainWindow) mainWindow.minimize(); return true; });
  handle('window:toggleMaximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return mainWindow.isMaximized();
  });
  handle('window:close', () => { if (mainWindow) mainWindow.close(); return true; });
  handle('window:isMaximized', () => Boolean(mainWindow && mainWindow.isMaximized()));

  // ---------- settings ----------
  handle('settings:get', () => settingsStore.get());
  handle('settings:update', (_e, patch) => settingsStore.update(patch || {}));
  handle('settings:reset', () => settingsStore.reset());

  // ---------- dialogs ----------
  handle('dialog:pickFiles', async () => {
    if (E2E) return e2eState.files.shift() || [];
    const r = await dialog.showOpenDialog(mainWindow, {
      title: '选择网易云 NCM 文件',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '网易云加密音乐 (*.ncm)', extensions: ['ncm'] }, { name: '所有文件', extensions: ['*'] }],
    });
    return r.canceled ? [] : r.filePaths;
  });
  handle('dialog:pickFolders', async () => {
    if (E2E) { const one = e2eState.dirs.shift() || null; return one ? [one] : []; }
    const r = await dialog.showOpenDialog(mainWindow, {
      title: '选择包含 NCM 的文件夹',
      properties: ['openDirectory', 'multiSelections'],
    });
    return r.canceled ? [] : r.filePaths;
  });
  handle('dialog:pickMediaFiles', async () => {
    if (E2E) return e2eState.files.shift() || [];
    const r = await dialog.showOpenDialog(mainWindow, {
      title: '选择音频或视频文件',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '音频和视频', extensions: ['mp3', 'flac', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'wma', 'aiff', 'ape', 'mp4', 'mkv', 'mov', 'avi', 'webm', 'ts', 'm4v', 'wmv', 'flv', 'mpg', 'mpeg', '3gp'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    return r.canceled ? [] : r.filePaths;
  });
  handle('dialog:pickDirectory', async () => {
    if (E2E) return e2eState.dirs.shift() || null;
    const r = await dialog.showOpenDialog(mainWindow, {
      title: '选择文件夹',
      properties: ['openDirectory', 'createDirectory'],
    });
    return r.canceled || !r.filePaths.length ? null : r.filePaths[0];
  });

  // ---------- scan / lyrics ----------
  handle('files:scan', async (event, paths) => {
    if (!Array.isArray(paths) || !paths.length) return { items: [], ignoredFiles: 0, truncated: false, errors: [] };
    const res = await require('./scan.cjs').scanPaths({
      paths,
      userData: app.getPath('userData'),
      onProgress: (p) => {
        try { event.sender.send('scan:progress', p); } catch { /* ignore */ }
      },
    });
    // Remember the folders/files chosen on the Convert page as local library
    // sources (folder roots or explicit files). This is async in the
    // background; library:update / library:progress events report the scan.
    try {
      const roots = [];
      const files = [];
      for (const p of paths) {
        try {
          const st = await fsp.stat(p);
          if (st.isDirectory()) roots.push(p);
          else if (st.isFile()) files.push(p);
        } catch { /* ignore missing path */ }
      }
      if (roots.length || files.length) library.addSources({ roots, files, label: '转换栏来源' });
      if (folderWatcher) { try { await folderWatcher.addRoots(paths); } catch { /* watcher is best-effort */ } }
    } catch { /* library sync must never break conversion scanning */ }
    return res;
  });
  handle('files:readLyrics', async (_e, sourcePath) => {
    const ncm = require('./ncm.cjs');
    const lyricPath = ncm.findLyricPath(String(sourcePath || ''));
    if (!lyricPath) return { found: false, path: '', text: '' };
    let text = '';
    try { text = ncm.readTextAuto(lyricPath); } catch (err) { throw new Error(`读取歌词失败：${err.message}`); }
    return { found: true, path: lyricPath, text: text.slice(0, 200000) };
  });

  // ---------- conversion ----------
  handle('convert:start', (_e, items) => queue.start(items));
  handle('convert:cancel', (_e, jobId) => queue.cancel(jobId));
  handle('convert:state', () => queue.getState());

  // ---------- history ----------
  handle('history:list', () => historyStore.list());
  handle('history:clear', () => { historyStore.clear(); return true; });
  handle('history:remove', (_e, id) => { historyStore.remove(String(id)); return true; });

  // ---------- local library / song management ----------
  const guardLibraryWrite = () => {
    if (queue && queue.isBusy()) throw new Error('正在转换歌曲，请等待完成或取消后再整理曲库');
    if (netease && netease.isDownloading()) throw new Error('正在下载歌曲，请等待完成或取消后再整理曲库');
  };
  handle('library:state', () => library.snapshot());
  handle('library:rescan', () => library.rescan());
  handle('library:addSources', async (_e, payload) => {
    const res = await library.addSources(payload || {});
    if (folderWatcher) { try { await folderWatcher.syncLibraryRoots(library.snapshot().roots.map((r) => r.path)); } catch { /* best-effort */ } }
    return res;
  });
  handle('library:removeRoot', (_e, id) => library.removeRoot(String(id || '')));
  handle('library:clearSources', () => library.clearSources());
  handle('library:match', (_e, songs) => library.match(songs));
  handle('library:organize', async (_e, opts) => {
    guardLibraryWrite(); const o = opts || {};
    const res = await library.organize(o);
    const u = res.undo;
    if (u && ((u.createdPaths && u.createdPaths.length) || (u.movedAudio && u.movedAudio.length))) {
      undoStore.push({ type: 'organize', label: `${o.action === 'move' ? '移动' : '复制'}整理 ${res.succeeded} 首`, data: u });
      safeSend('undo:changed', undoStore.status());
    }
    delete res.undo; res.undoAvailable = Boolean(u && ((u.createdPaths && u.createdPaths.length) || (u.movedAudio && u.movedAudio.length)));
    return res;
  });
  handle('library:renamePreview', (_e, opts) => library.renamePreview(opts || {}));
  handle('library:renameApply', async (_e, opts) => {
    guardLibraryWrite();
    const res = await library.renameApply(opts || {});
    const u = res.undo;
    if (u && ((u.audioPairs && u.audioPairs.length) || (u.lyricPairs && u.lyricPairs.length))) {
      undoStore.push({ type: 'rename', label: `批量改名 ${res.renamed} 个`, data: u });
      safeSend('undo:changed', undoStore.status());
    }
    delete res.undo;
    return res;
  });
  handle('undo:status', () => undoStore.status());
  handle('undo:perform', async () => {
    guardLibraryWrite();
    const r = await undoStore.undoLast();
    if (r.addedRootId) { try { await library.removeRoot(r.addedRootId); } catch { /* rescan below */ await library.rescan(); } }
    else await library.rescan();
    safeSend('undo:changed', undoStore.status());
    return r;
  });
  handle('updater:status', () => updater.status());
  handle('updater:check', () => updater.check());
  handle('updater:download', () => updater.download());
  handle('updater:install', () => updater.install());
  handle('library:findDuplicates', () => library.findDuplicates());
  handle('library:trashFiles', (_e, paths) => { guardLibraryWrite(); return library.trashFiles(paths); });
  handle('library:planArtistCopyCleanup', () => library.planArtistCopyCleanup());
  handle('library:cleanupRedundantArtistCopies', () => { guardLibraryWrite(); return library.cleanupRedundantArtistCopies(); });
  handle('library:analyzeArtists', (_e, artists) => library.analyzeArtists(artists || []));
  handle('library:setArtistDecisions', (_e, decisions) => library.setArtistDecisions(decisions || []));
  handle('watch:getPending', () => folderWatcher.getPending());
  handle('watch:dismiss', (_e, paths) => folderWatcher.dismiss(paths));
  handle('watch:checkNow', () => folderWatcher.checkNow());

  // ---------- AI-assisted tag completion ----------
  handle('ai:getConfig', () => ai.getConfig());
  handle('ai:updateConfig', (_e, patch) => ai.updateConfig(patch || {}));
  handle('ai:test', () => ai.testConnection());

  const guardTagWrite = () => {
    if (queue && queue.isBusy()) throw new Error('正在转换歌曲，请等待完成或取消后再修改歌曲信息');
    if (netease && netease.isDownloading()) throw new Error('正在下载歌曲，请等待完成或取消后再修改歌曲信息');
  };

  handle('metadata:lookup', async (_e, targets) => {
    const raw = Array.isArray(targets) ? targets : [];
    const list = raw.filter((t) => t && t.id !== undefined).slice(0, 20).map((t) => ({
      id: String(t.id), title: String(t.title || ''), artist: String(t.artist || ''),
      album: String(t.album || ''), fileName: String(t.fileName || ''), path: String(t.path || ''),
      durationMs: Number(t.durationMs) || 0,
      missingFields: Array.isArray(t.missingFields) ? t.missingFields.map(String) : [],
    }));
    if (!list.length) return { results: [], total: raw.length, truncated: false };
    const results = await metadataFill.lookupMissingCandidates(list, (q, o) => netease.search(q, o), { limit: 20, perTarget: 6 });
    return { results, total: raw.length, truncated: raw.length > 20 };
  });

  handle('media:scan', async (_e, paths) => {
    if (!mediaTools) throw new Error('音频工具尚未准备完成');
    return mediaTools.scan(Array.isArray(paths) ? paths : []);
  });
  handle('media:process', async (event, payload) => {
    if (!mediaTools) throw new Error('音频工具尚未准备完成');
    const p = payload || {};
    const input = path.resolve(String(p.inputPath || ''));
    const kind = String(p.kind || 'audio');
    const trimMode = String(p.trimMode || 'none');
    const startSec = trimMode !== 'none' ? Number(p.startSec) || 0 : 0;
    const endSec = trimMode !== 'none' ? Number(p.endSec) || 0 : undefined;
    const jobId = String(p.jobId || '');
    const result = await mediaTools.render({
      inputPath: input, startSec, endSec: endSec || undefined,
      format: String(p.format || 'mp3').toLowerCase(), bitrate: String(p.bitrate || ''),
      keepSource: true, label: kind === 'video' ? '提取音频' : '剪切', mode: kind === 'video' ? trimMode : 'audio',
    }, (progress) => {
      try { event.sender.send('media:progress', { jobId, progress }); } catch { /* ignore */ }
    });
    let sourceRemoved = false; let warning = '';
    if (p.keepSource === false) {
      try { await shell.trashItem(input); sourceRemoved = true; }
      catch (err) { warning = `输出成功，但原文件移入回收站失败：${err && err.message ? err.message : err}`; }
    }
    result.sourceKept = !sourceRemoved; result.sourceRemoved = sourceRemoved; result.jobId = jobId; result.warning = warning;
    return result;
  });

  function lyricsForTrack(track, snap) {
    const dir = path.dirname(track.path).toLowerCase();
    const lyricDir = path.join(path.dirname(track.path), '歌词').toLowerCase();
    const stem = path.basename(track.path, path.extname(track.path)).toLowerCase();
    const all = (snap.lyrics || []).filter((l) => {
      const d = path.dirname(l.path).toLowerCase();
      if (d !== dir && d !== lyricDir) return false;
      return l.fileName.toLowerCase().startsWith(`${stem}.`) && l.fileName.toLowerCase().endsWith('.lrc');
    });
    const main = all.filter((l) => l.fileName.toLowerCase() === `${stem}.lrc`);
    return { main, all, mainPath: main.length ? main[0].path : (track.lyricPath || '') };
  }
  function uniqueLyricTarget(dir, fileName) {
    let candidate = path.join(dir, fileName);
    let n = 1; const ext = path.extname(fileName), base = path.basename(fileName, ext);
    while (fs.existsSync(candidate)) { candidate = path.join(dir, `${base} (${n})${ext}`); n += 1; }
    return candidate;
  }

  handle('lyrics:inventory', async () => {
    const snap = library.snapshot();
    const copySet = new Set((snap.artistCopies || []).map((p) => path.resolve(p).toLowerCase()));
    const audioMeta = require('./audio-meta.cjs');
    const items = []; const stats = { total: 0, file: 0, embedded: 0, both: 0, missing: 0, withLyrics: 0 };
    for (const t of snap.tracks) {
      if (copySet.has(path.resolve(t.path).toLowerCase())) continue;
      try { if (!fs.existsSync(t.path)) continue; } catch { continue; }
      const lf = lyricsForTrack(t, snap);
      const editable = metadataFill.isEditableTagFile(t.path, t.format);
      let embedded = false;
      // Check embedded text even when a sidecar .lrc exists: after embedding
      // those rows become "both" (外置 + 内嵌), not invisible to the UI.
      if (editable) embedded = Boolean(audioMeta.readEmbeddedLyrics(t.path));
      const state = lf.main.length ? (embedded ? 'both' : 'file') : (embedded ? 'embedded' : 'missing');
      stats.total += 1; stats[state] += 1; if (state !== 'missing') stats.withLyrics += 1;
      items.push({
        key: t.key, path: t.path, dir: t.dir, fileName: t.fileName, title: t.title || t.fileName, artist: t.artist || '',
        format: t.format, durationMs: t.durationMs || 0, editable, state, embedded,
        lyricFiles: lf.all.map((l) => ({ path: l.path, fileName: l.fileName, size: l.size || 0 })),
        mainLyricPath: lf.mainPath || '',
      });
    }
    items.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'zh-CN'));
    return { items, stats };
  });

  handle('lyrics:embed', async (_e, payload) => {
    guardTagWrite();
    const keys = new Set(Array.isArray(payload && payload.keys) ? payload.keys.map(String) : []);
    const deleteSidecar = Boolean(payload && payload.deleteSidecar);
    const snap = library.snapshot();
    const ncmMod = require('./ncm.cjs');
    const results = []; let embedded = 0; let deletedLyrics = 0; let skippedNoFile = 0; let skippedUnsupported = 0; let failed = 0;
    for (const t of snap.tracks) {
      if (!keys.has(t.key)) continue;
      if (!metadataFill.isEditableTagFile(t.path, t.format)) { skippedUnsupported += 1; results.push({ key: t.key, fileName: t.fileName, ok: false, error: '目前只支持嵌入 FLAC / MP3' }); continue; }
      const lf = lyricsForTrack(t, snap);
      const sidecar = lf.mainPath && fs.existsSync(lf.mainPath) ? lf.mainPath : (ncmMod.findLyricPath(t.path) || '');
      if (!sidecar) { skippedNoFile += 1; results.push({ key: t.key, fileName: t.fileName, ok: false, error: '没有可嵌入的 .lrc 文件' }); continue; }
      try {
        const text = ncmMod.readTextAuto(sidecar);
        if (!String(text || '').trim()) throw new Error('LRC 文件内容为空');
        ncmMod.writeAudioTags(t.path, { lyrics: String(text) });
        embedded += 1;
        let deleted = false; let deleteError = '';
        if (deleteSidecar) {
          try { await shell.trashItem(sidecar); deleted = true; deletedLyrics += 1; }
          catch (err) { deleteError = (err && err.message) || String(err); }
        }
        results.push({ key: t.key, fileName: t.fileName, ok: true, deleted, deleteError, sidecar });
      } catch (err) { failed += 1; results.push({ key: t.key, fileName: t.fileName, ok: false, error: (err && err.message) || String(err) }); }
    }
    if (embedded > 0) await library.rescan();
    return { embedded, deletedLyrics, failed, skippedNoFile, skippedUnsupported, results };
  });

  handle('lyrics:clearEmbedded', async (_e, payload) => {
    guardTagWrite();
    const keys = new Set(Array.isArray(payload && payload.keys) ? payload.keys.map(String) : []);
    const snap = library.snapshot(); const ncmMod = require('./ncm.cjs');
    const results = []; let cleared = 0; let failed = 0; let skippedUnsupported = 0;
    for (const t of snap.tracks) {
      if (!keys.has(t.key)) continue;
      if (!metadataFill.isEditableTagFile(t.path, t.format)) { skippedUnsupported += 1; continue; }
      try { ncmMod.writeAudioTags(t.path, { lyrics: '' }); cleared += 1; results.push({ key: t.key, fileName: t.fileName, ok: true }); }
      catch (err) { failed += 1; results.push({ key: t.key, fileName: t.fileName, ok: false, error: (err && err.message) || String(err) }); }
    }
    if (cleared > 0) await library.rescan();
    return { cleared, failed, skippedUnsupported, results };
  });

  handle('lyrics:lookup', async (event, payload) => {
    // Do not cap a "select all" batch at 60/30 items. Use the lighter legacy
    // search endpoint (cloudsearch rate-limits after roughly 30 rapid queries
    // with "操作过于频繁"), run a small worker pool, and retry transient busy
    // responses with backoff.
    const list = Array.isArray(payload) ? payload.slice(0, 6000) : [];
    const out = new Array(list.length);
    let done = 0; let next = 0;
    const emit = () => { try { event.sender.send('lyrics:lookupProgress', { done, total: list.length }); } catch { /* ignore */ } };
    emit();
    async function searchOne(t) {
      const key = String(t.key || t.id); const query = `${t.title || ''} ${t.artist || ''}`.trim();
      if (!query) return { key, query, candidates: [], error: '缺少歌名和歌手' };
      const target = { ...t, fileName: t.fileName || path.basename(t.path || t.fileName || '') };
      let lastErr = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          const res = await netease.searchLyricsCandidates(query, { limit: 8 });
          const pool = (res.songs || []).slice();
          pool.sort((a, b) => metadataFill.candidateScore(target, b) - metadataFill.candidateScore(target, a));
          return { key, query, candidates: pool.slice(0, 6).map((c) => ({ ...c })) };
        } catch (err) {
          lastErr = err; const msg = String((err && err.message) || '');
          if (!/频繁|繁忙|稍后|超时|timeout|network|ECONN|socket|temporar/i.test(msg)) break;
          await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
        }
      }
      return { key, query, candidates: [], error: (lastErr && lastErr.message) || String(lastErr || '搜索失败') };
    }
    async function worker() {
      for (;;) {
        const i = next; next += 1;
        if (i >= list.length) break;
        out[i] = await searchOne(list[i]);
        done += 1; emit();
        await new Promise((r) => setTimeout(r, 55));
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, list.length) }, () => worker()));
    emit();
    return { results: out };
  });

  handle('lyrics:duplicates', async () => {
    const libMod = require('./library.cjs');
    const crypto = require('node:crypto');
    const snap = library.snapshot();
    const lyrics = (snap.lyrics || []).filter((l) => { try { return fs.existsSync(l.path); } catch { return false; } });
    const hashByKey = new Map();
    for (const l of lyrics) {
      try { hashByKey.set(l.key, crypto.createHash('sha256').update(await fsp.readFile(l.path)).digest('hex')); }
      catch { /* unreadable */ }
    }
    const ownerByKey = new Map();
    for (const t of snap.tracks || []) {
      if (!t.lyricPath) continue;
      const lk = crypto.createHash('sha1').update(path.resolve(t.lyricPath).toLowerCase()).digest('hex');
      if (!ownerByKey.has(lk)) {
        ownerByKey.set(lk, `${libMod.normalizeText(t.title)}::${libMod.normalizeArtistTokens(t.artist).slice().sort().join('|')}::${Math.round((Number(t.durationMs) || 0) / 1000)}`);
      }
    }
    const raw = libMod.buildLyricDuplicateGroups(lyrics, hashByKey, ownerByKey);
    const copySet = new Set((snap.artistCopies || []).map((p) => path.resolve(p).toLowerCase()));
    const groups = []; let skippedCopy = 0;
    for (const g of raw) {
      if (g.tracks.some((t) => copySet.has(path.resolve(t.path).toLowerCase()))) { skippedCopy += 1; continue; }
      groups.push(g);
    }
    return { groups, scannedLyrics: lyrics.length, skippedCopyGroups: skippedCopy };
  });

  handle('lyrics:download', async (_e, payload) => {
    guardTagWrite();
    const p = payload || {};
    const snap = library.snapshot();
    const track = snap.tracks.find((t) => t.key === String(p.trackKey || '')) || snap.tracks.find((t) => path.resolve(t.path).toLowerCase() === path.resolve(String(p.trackPath || '')).toLowerCase());
    if (!track) throw new Error('歌曲不在本地曲库中');
    const data = await netease.getLyrics(Number(p.songId));
    const hasOriginal = Boolean(String(data.lyric || '').trim());
    const includeTranslation = p.includeTranslation !== false;
    const hasTranslation = includeTranslation && Boolean(String(data.translation || '').trim());
    if (!hasOriginal && !hasTranslation) throw new Error('网易云没有这首歌的歌词');
    const dir = path.join(path.dirname(track.path), '歌词');
    await fsp.mkdir(dir, { recursive: true });
    const stem = path.basename(track.path, path.extname(track.path));
    let originalPath = ''; let translationPath = '';
    if (hasOriginal) { originalPath = uniqueLyricTarget(dir, `${stem}.lrc`); await fsp.writeFile(originalPath, `\ufeff${data.lyric.replace(/^\ufeff/, '')}`, 'utf8'); }
    if (hasTranslation) { translationPath = uniqueLyricTarget(dir, `${stem}.trans.lrc`); await fsp.writeFile(translationPath, `\ufeff${data.translation.replace(/^\ufeff/, '')}`, 'utf8'); }
    if (!p.skipRescan) await library.rescan();
    return { originalPath, translationPath, hasOriginal, hasTranslation, trackKey: track.key };
  });

  handle('metadata:releaseDate', async (_e, payload) => {
    if (!netease || !payload) return { date: '', publishTime: 0, source: '' };
    return netease.getReleaseDate(payload.songId, payload.albumId || 0);
  });

  handle('metadata:applyLocal', async (_e, payload) => {
    guardTagWrite();
    const edits = Array.isArray(payload && payload.edits) ? payload.edits.slice(0, 60) : [];
    if (!edits.length) throw new Error('没有要应用的歌曲信息');
    const byPath = new Map(library.snapshot().tracks.map((t) => [path.resolve(t.path).toLowerCase(), t]));
    const results = [];
    let updated = 0;
    for (const e of edits) {
      const p = path.resolve(String((e && e.path) || ''));
      const tr = byPath.get(p.toLowerCase());
      if (!tr) { results.push({ path: p, ok: false, error: '不在当前本地曲库中' }); continue; }
      if (!metadataFill.isEditableTagFile(p, tr.format)) { results.push({ path: p, ok: false, error: '目前仅支持把信息写入 FLAC / MP3 文件' }); continue; }
      const fields = {};
      if (typeof e.title === 'string' && e.title.trim()) fields.title = e.title.trim().slice(0, 300);
      if (typeof e.artist === 'string' && e.artist.trim()) fields.artist = e.artist.trim().slice(0, 300);
      if (typeof e.album === 'string') fields.album = e.album.trim().slice(0, 300);
      const warnings = [];
      if (typeof e.releaseDate === 'string' && e.releaseDate.trim()) fields.date = e.releaseDate.trim().slice(0, 40);
      else if (e.songId && netease) {
        try {
          const rd = await netease.getReleaseDate(Number(e.songId), Number(e.albumId) || 0);
          if (rd && rd.date) fields.date = rd.date;
          else warnings.push('网易云没有该歌曲的发行日期');
        } catch (err) { warnings.push('查询网易云发行日期失败'); }
      }
      if (e.coverUrl) {
        try {
          const cover = await metadataFill.fetchCover(String(e.coverUrl));
          if (cover) fields.cover = cover; else warnings.push('没有可用的封面地址');
        } catch (err) { warnings.push((err && err.message) || '封面下载失败'); }
      }
      try {
        ncmMod.writeAudioTags(p, fields);
        updated += 1;
        results.push({ path: p, ok: true, cover: Boolean(fields.cover), warnings });
      } catch (err) {
        results.push({ path: p, ok: false, error: (err && err.message) || String(err) });
      }
    }
    await library.rescan();
    return { updated, failed: results.filter((x) => !x.ok).length, results };
  });

  handle('metadata:applyNcm', async (_e, payload) => {
    guardTagWrite();
    const edits = Array.isArray(payload && payload.edits) ? payload.edits.slice(0, 10000) : [];
    if (!edits.length) throw new Error('没有要转换并补全信息的 NCM 文件');
    const releaseDates = new Map();
    for (let i = 0; i < edits.length; i += 1) {
      const e = edits[i];
      if (typeof e.releaseDate === 'string' && e.releaseDate.trim()) { releaseDates.set(String(e.key || `meta-${i}`), e.releaseDate.trim().slice(0, 40)); continue; }
      if (e.songId && netease) {
        try {
          const rd = await netease.getReleaseDate(Number(e.songId), Number(e.albumId) || 0);
          if (rd && rd.date) releaseDates.set(String(e.key || `meta-${i}`), rd.date);
        } catch { /* optional release date */ }
      }
    }
    const items = edits.map((e, i) => ({
      key: String(e.key || `meta-${i}`), sourcePath: String(e.sourcePath || ''),
      title: String(e.title || ''), artist: String(e.artist || ''), format: '',
      overrides: { title: String(e.title || ''), artist: String(e.artist || ''), album: String(e.album || '') },
      deleteSourceAfter: true,
    }));
    const startedJob = queue.start(items);
    await queue.waitForIdle();
    const state = queue.getState();
    const details = [];
    for (let i = 0; i < edits.length; i += 1) {
      const e = edits[i]; const key = String(e.key || `meta-${i}`);
      const r = state.items && state.items[key];
      let coverOk = false; let coverError = '';
      if (r && r.status === 'success' && r.outputPath) {
        if (e.coverUrl) {
          try {
            const cover = await metadataFill.fetchCover(String(e.coverUrl));
            if (cover) { ncmMod.writeAudioTags(r.outputPath, { cover }); coverOk = true; }
            else coverError = '没有可用的封面地址';
          } catch (err) { coverError = (err && err.message) || '封面下载失败'; }
        }
        const rd = releaseDates.get(key);
        if (rd) {
          try { ncmMod.writeAudioTags(r.outputPath, { date: rd }); }
          catch (err) { if (!coverError) coverError = (err && err.message) || '发行日期写入失败'; }
        }
      }
      details.push({ key, status: r ? r.status : 'missing', outputPath: r && r.outputPath || '', error: r && r.error || '', coverOk, coverError, releaseDate: releaseDates.get(key) || '', warning: r && r.warning || '' });
    }
    await library.rescan();
    return { jobId: startedJob.jobId, state, details };
  });

  handle('ai:completeLibrary', async (_e, payload) => {
    guardTagWrite();
    const keys = new Set(Array.isArray(payload && payload.keys) ? payload.keys.map(String) : []);
    const snap = library.snapshot();
    const copySet = new Set((snap.artistCopies || []).map((p) => path.resolve(p).toLowerCase()));
    const selected = snap.tracks.filter((t) => keys.has(t.key) && !copySet.has(path.resolve(t.path).toLowerCase()));
    if (!selected.length) throw new Error('请先在曲库总览勾选要补全的歌曲');
    const editable = selected.filter((t) => metadataFill.isEditableTagFile(t.path, t.format));
    const skippedUnsupported = selected.length - editable.length;
    const prepared = []; let skippedComplete = 0;
    for (const track of editable) {
      let need = metadataFill.missingCompletionNeed(track);
      let feat = null;
      if (need.includes('subtitle')) {
        feat = aiMod.extractFeatFromTitle(track.title);
        if (feat) need = need.filter((x) => x !== 'subtitle');
      }
      if (!need.length && !feat) { skippedComplete += 1; continue; }
      prepared.push({ track, need, feat });
    }
    if (!prepared.length) {
      return {
        applied: [], pending: [], skippedComplete, skippedUnsupported, skippedNoInfo: 0, errors: [],
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }, model: ai.getConfig().model, cachedCount: 0, hasBackup: false, uniqueSongs: 0, duplicateSaved: 0, neteaseDates: 0,
      };
    }
    // Several files can be the same song (same base title, artist and duration;
    // format/album may differ). Ask the API once per song, then fan the answered
    // fields out to every file in the group that still needs them.
    const normKey = (v) => String(v || '').normalize('NFKC').toLowerCase().replace(/[\s\u3000]+/g, ' ').replace(/[\-–—_.·'’“”"]/g, '').trim();
    const groups = new Map();
    for (const p of prepared) {
      const baseTitle = p.feat ? p.feat.title : p.track.title;
      const k = `${normKey(baseTitle)}|${normKey(p.track.artist)}|${Math.round((Number(p.track.durationMs) || 0) / 1000)}`;
      if (!groups.has(k)) groups.set(k, { rep: p, members: [], need: new Set() });
      const g = groups.get(k); g.members.push(p); for (const f of p.need) g.need.add(f);
    }
    const groupList = Array.from(groups.values());
    // Release dates are factual data: resolve them from a strict NetEase
    // match first (publishTime of song/album), and send only the remaining
    // fields to the AI model. This both improves accuracy and avoids asking
    // the model for dates it does not know.
    for (const g of groupList) g.aiNeed = new Set(g.need);
    const dateGroups = groupList.filter((g) => g.need.has('releaseDate'));
    let neteaseDates = 0;
    if (netease && dateGroups.length) {
      let dateDone = 0; let dateNext = 0;
      safeSend('ai:progress', { phase: 'date', done: 0, total: dateGroups.length, current: '' });
      const dateWorker = async () => {
        for (;;) {
          const idx = dateNext; dateNext += 1;
          if (idx >= dateGroups.length) break;
          const g = dateGroups[idx];
          const track = g.rep.track;
          let resolved = null;
          for (let attempt = 0; attempt < 2 && !resolved; attempt += 1) {
            try {
              resolved = await metadataFill.lookupReleaseDate(
                { title: g.rep.feat ? g.rep.feat.title : track.title, artist: track.artist, album: track.album, fileName: track.fileName, path: track.path, durationMs: track.durationMs },
                (q, o) => netease.searchLyricsCandidates(q, o),
                (songId, albumId) => netease.getReleaseDate(songId, albumId),
              );
            } catch { if (attempt === 0) await new Promise((r) => setTimeout(r, 400)); }
          }
          if (resolved && resolved.date) {
            g.neteaseDate = resolved.date; g.neteaseMatch = resolved;
            g.aiNeed.delete('releaseDate'); neteaseDates += 1;
          }
          dateDone += 1;
          safeSend('ai:progress', { phase: 'date', done: dateDone, total: dateGroups.length, current: track.fileName || '' });
          await new Promise((r) => setTimeout(r, 55));
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, dateGroups.length) }, () => dateWorker()));
    }
    const aiGroups = groupList.filter((g) => g.aiNeed.size > 0);
    const input = aiGroups.map((g) => {
      const gi = groupList.indexOf(g);
      return {
        id: String(gi), title: g.rep.feat ? g.rep.feat.title : (g.rep.track.title || ''),
        artist: g.rep.track.artist || '', album: g.rep.track.album || '',
        durationMs: g.rep.track.durationMs || 0, need: Array.from(g.aiNeed),
      };
    });
    aiAbort = new AbortController();
    safeSend('ai:progress', { phase: 'request', done: 0, total: input.length, current: '' });
    let reply = { results: [], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }, model: ai.getConfig().model, cachedCount: 0 };
    try {
      if (input.length) {
        reply = await ai.completeMetadata(input, {
          batchSize: 6, signal: aiAbort.signal,
          onProgress: (p) => safeSend('ai:progress', { phase: 'request', done: p.done, total: p.total, current: '' }),
        });
      }
    } finally { aiAbort = null; }
    const byId = new Map((reply.results || []).map((r) => [String(r.id), r]));
    const auto = []; const pending = []; const errors = []; let skippedNoInfo = 0;
    groupList.forEach((g, gi) => {
      let r = byId.get(String(gi));
      if (!r && g.aiNeed.size === 0) r = { confidence: 1, uncertainFields: [], subtitle: '', releaseDate: g.neteaseDate || '', genre: '', language: '' };
      if (!r) {
        for (const p of g.members) errors.push({ key: p.track.key, path: p.track.path, fileName: p.track.fileName, error: 'AI 没有返回这首歌的结果' });
        return;
      }
      for (const p of g.members) {
        const suggestion = {};
        if (p.feat) { suggestion.title = p.feat.title; suggestion.subtitle = p.feat.subtitle; }
        if (p.need.includes('subtitle') && !p.feat && r.subtitle) suggestion.subtitle = r.subtitle;
        if (p.need.includes('releaseDate')) { const dv = g.neteaseDate || r.releaseDate; if (dv) suggestion.releaseDate = dv; }
        if (p.need.includes('genre') && r.genre) suggestion.genre = r.genre;
        if (p.need.includes('language') && r.language) suggestion.language = r.language;
        const uncertain = (r.uncertainFields || []).filter((f) => (p.need.includes(f) && !(f === 'releaseDate' && g.neteaseDate)) || (!p.feat && f === 'subtitle'));
        const needsReview = uncertain.length > 0 || r.confidence === null || r.confidence < 0.75;
        if (!Object.keys(suggestion).length) { skippedNoInfo += 1; continue; }
        const base = {
          key: p.track.key, path: p.track.path, fileName: p.track.fileName, title: p.track.title, artist: p.track.artist,
          suggestion, current: metadataFill.backupFieldsFromTrack(p.track),
          confidence: r.confidence, uncertainFields: uncertain,
        };
        if (needsReview) pending.push({ ...base, reason: uncertain.length ? `AI 对 ${uncertain.join(' / ')} 拿不准` : 'AI 置信度偏低' });
        else auto.push({ track: p.track, suggestion });
      }
    });
    const applied = []; const backupEntries = [];
    for (let aiIdx = 0; aiIdx < auto.length; aiIdx += 1) {
      const a = auto[aiIdx];
      const fields = metadataFill.fieldsForTagWrite(a.suggestion);
      try {
        const before = metadataFill.backupFieldsFromTrack(a.track);
        ncmMod.writeAudioTags(a.track.path, fields);
        backupEntries.push({ key: a.track.key, path: a.track.path, before, after: fields });
        applied.push({ key: a.track.key, path: a.track.path, fileName: a.track.fileName, fields: a.suggestion });
        safeSend('ai:progress', { phase: 'write', done: aiIdx + 1, total: auto.length, current: a.track.fileName });
      } catch (err) {
        errors.push({ key: a.track.key, path: a.track.path, fileName: a.track.fileName, error: (err && err.message) || String(err) });
      }
    }
    if (backupEntries.length) {
      tagBackup.save(backupEntries);
      await library.rescan();
    }
    safeSend('ai:progress', { phase: 'done', done: 1, total: 1, current: '' });
    return {
      applied, pending, skippedComplete, skippedUnsupported, skippedNoInfo, errors,
      usage: reply.usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      model: reply.model || '', cachedCount: reply.cachedCount || 0, hasBackup: backupEntries.length > 0,
      uniqueSongs: groupList.length, duplicateSaved: prepared.length - groupList.length, neteaseDates,
    };
  });

  handle('ai:cancelComplete', () => {
    if (aiAbort && !aiAbort.signal.aborted) aiAbort.abort();
    return { cancelled: true };
  });

  handle('ai:applyCompletion', async (_e, payload) => {
    guardTagWrite();
    const edits = Array.isArray(payload && payload.edits) ? payload.edits.slice(0, 10000) : [];
    if (!edits.length) throw new Error('没有要确认写入的歌曲');
    const snap = library.snapshot(); const byPath = new Map(snap.tracks.map((t) => [path.resolve(t.path).toLowerCase(), t]));
    const applied = []; const errors = []; const backupEntries = [];
    for (const e of edits) {
      const p = path.resolve(String((e && e.path) || ''));
      const tr = byPath.get(p.toLowerCase());
      if (!tr) { errors.push({ path: p, fileName: path.basename(p), error: '不在当前本地曲库中' }); continue; }
      if (!metadataFill.isEditableTagFile(p, tr.format)) { errors.push({ path: p, fileName: tr.fileName, error: '目前仅支持写入 FLAC / MP3 文件' }); continue; }
      const s = e.fields || e.suggestion || {};
      const clean = {};
      for (const f of ['title', 'subtitle', 'releaseDate', 'genre', 'language']) if (typeof s[f] === 'string' && s[f].trim()) clean[f] = s[f].trim();
      if (!Object.keys(clean).length) { errors.push({ path: p, fileName: tr.fileName, error: '没有可写入的字段' }); continue; }
      try {
        const before = metadataFill.backupFieldsFromTrack(tr);
        ncmMod.writeAudioTags(p, metadataFill.fieldsForTagWrite(clean));
        backupEntries.push({ key: tr.key, path: p, before, after: clean });
        applied.push({ key: tr.key, path: p, fileName: tr.fileName, fields: clean });
      } catch (err) { errors.push({ path: p, fileName: tr.fileName, error: (err && err.message) || String(err) }); }
    }
    if (backupEntries.length) { tagBackup.save(backupEntries); await library.rescan(); }
    return { applied, errors, hasBackup: backupEntries.length > 0 };
  });

  handle('ai:undoLast', async () => {
    const backup = tagBackup.load();
    const entries = backup && Array.isArray(backup.entries) ? backup.entries : [];
    if (!entries.length) throw new Error('没有可撤销的 AI 写入记录');
    const restored = []; const errors = [];
    for (const en of entries) {
      try {
        if (!fs.existsSync(en.path)) throw new Error('文件已不存在');
        if (!metadataFill.isEditableTagFile(en.path)) throw new Error('格式不支持');
        const b = en.before || {};
        ncmMod.writeAudioTags(en.path, {
          title: b.title || '', subtitle: b.subtitle || '', date: b.releaseDate || '',
          genre: b.genre || '', language: b.language || '',
        });
        restored.push(en.path);
      } catch (err) { errors.push({ path: en.path, error: (err && err.message) || String(err) }); }
    }
    if (restored.length) { tagBackup.clear(); await library.rescan(); }
    return { restored: restored.length, errors };
  });

  // ---------- music folder discovery ----------
  handle('discovery:detectNetease', () => require('./discovery.cjs').detectNeteasePathsSync());
  handle('discovery:start', (event, opts) => {
    if (discoveryJob) throw new Error('已有检索任务正在进行，请稍候或先取消');
    const { runDiscovery } = require('./discovery.cjs');
    const jobId = `disc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const controller = new AbortController();
    const job = { jobId, controller, done: false };
    discoveryJob = job;
    const send = (type, payload = {}) => {
      try { event.sender.send('discovery:event', { jobId, type, ...payload }); } catch { /* renderer closed */ }
    };
    const configured = Number(settingsStore.get().minMusicDurationSec) || 60;
    const minDurationSec = opts && opts.minDurationSec !== undefined
      ? Math.max(10, Math.min(600, Number(opts.minDurationSec) || configured))
      : configured;
    (async () => {
      try {
        send('progress', { progress: { phase: 'starting', done: 0, total: 0, current: '' } });
        const result = await runDiscovery({
          scope: opts && opts.scope === 'paths' ? 'paths' : 'full',
          paths: (opts && Array.isArray(opts.paths)) ? opts.paths : [],
          minDurationSec,
          signal: controller.signal,
          onProgress: (progress) => send('progress', { progress }),
        });
        job.done = true;
        if (controller.signal.aborted) send('cancelled', {});
        else send('done', { result });
      } catch (err) {
        if (controller.signal.aborted || (err && err.name === 'AbortError')) send('cancelled', {});
        else send('error', { message: (err && err.message) || String(err) });
      } finally {
        if (discoveryJob === job) discoveryJob = null;
      }
    })();
    return { jobId };
  });
  handle('discovery:cancel', (_e, jobId) => {
    if (discoveryJob && (!jobId || discoveryJob.jobId === jobId)) {
      discoveryJob.controller.abort();
      return true;
    }
    return false;
  });

  // ---------- tags ----------
  handle('tags:update', (_e, payload) => {
    const p = payload || {};
    if (typeof p.filePath !== 'string' || !p.filePath) throw new Error('缺少文件路径');
    const ncm = require('./ncm.cjs');
    if (!fs.existsSync(p.filePath)) throw new Error('目标文件不存在，可能已被移动或删除');
    if (!/\.(flac|mp3)$/i.test(p.filePath)) throw new Error('仅支持编辑 FLAC / MP3 文件的标签');
    const fields = {};
    if (p.title !== undefined) fields.title = String(p.title).slice(0, 300);
    if (p.artist !== undefined) fields.artist = String(p.artist).slice(0, 300);
    if (p.album !== undefined) fields.album = String(p.album).slice(0, 300);
    ncm.writeAudioTags(p.filePath, fields);
    return { ok: true, audio: ncm.readAudioInfo(p.filePath) };
  });

  // ---------- shell helpers ----------
  handle('shell:showItemInFolder', (_e, filePath) => {
    if (typeof filePath !== 'string' || !filePath) throw new Error('缺少文件路径');
    if (!fs.existsSync(filePath)) throw new Error('文件不存在，可能已被移动或删除');
    if (!E2E) shell.showItemInFolder(filePath);
    return true;
  });
  handle('shell:openPath', async (_e, filePath) => {
    if (typeof filePath !== 'string' || !filePath) throw new Error('缺少文件路径');
    if (!fs.existsSync(filePath)) throw new Error('文件不存在，可能已被移动或删除');
    if (E2E) return true;
    const err = await shell.openPath(filePath);
    if (err) throw new Error(err);
    return true;
  });

  // ---------- NetEase ----------
  handle('netease:session', (_e, opts) => netease.getSession(opts || {}));
  handle('netease:qrCreate', () => netease.qrCreate());
  handle('netease:qrCheck', (_e, key) => netease.qrCheck(key));
  handle('netease:logout', () => netease.logout());
  handle('netease:search', (_e, payload) => netease.search(payload && payload.keywords, payload || {}));
  handle('netease:searchArtists', (_e, payload) => netease.searchArtists(payload && payload.keywords, payload || {}));
  handle('netease:searchAlbums', (_e, payload) => netease.searchAlbums(payload && payload.keywords, payload || {}));
  handle('netease:artistSongs', (_e, payload) => netease.getArtistSongs(payload && payload.id, payload || {}));
  handle('netease:artistAlbums', (_e, payload) => netease.getArtistAlbums(payload && payload.id, payload || {}));
  handle('netease:albumDetails', (_e, id) => netease.getAlbumDetails(id));
  handle('netease:playlists', () => netease.getPlaylists());
  handle('netease:user', (_e, uid) => netease.getUser(uid));
  handle('netease:playlistTracks', (_e, payload) => netease.getPlaylistTracks(payload && payload.id, payload || {}));
  handle('netease:downloadStart', (_e, tracks) => netease.startDownload(tracks));
  handle('netease:downloadCancel', (_e, jobId) => netease.cancelDownload(jobId));
  handle('netease:downloadState', () => netease.getDownloadState());
}

async function onReady() {
  nativeTheme.themeSource = 'light';
  Menu.setApplicationMenu(null);
  initE2eQueues();
  const userData = app.getPath('userData');
  const defaultDownloadDir = path.join(app.getPath('music'), '全能转换王下载');
  settingsStore = require('./settings.cjs').createSettingsStore(userData, { downloadDir: defaultDownloadDir });
  historyStore = require('./history.cjs').createHistoryStore(userData, { onChange: () => safeSend('history:changed') });
  ai = require('./ai.cjs').createAiService({ userData, safeStorage });
  let ffmpegExe = '';
  try {
    ffmpegExe = app.isPackaged
      ? path.join(process.resourcesPath, 'ffmpeg', 'ffmpeg.exe')
      : require('ffmpeg-static');
  } catch { ffmpegExe = ''; }
  mediaTools = require('./media-tools.cjs').createMediaTools({ getFfmpegPath: () => ffmpegExe });
  const { createLibraryService } = require('./library.cjs');
  library = createLibraryService({
    userData,
    getSettings: () => settingsStore.get(),
    trashItem: async (p) => { await shell.trashItem(p); },
    onUpdate: (s) => safeSend('library:update', s),
    onProgress: (p) => safeSend('library:progress', p),
    classifyArtist: async (name) => ai.classifyArtistName(name),
  });
  const { createFolderWatcher } = require('./folder-watcher.cjs');
  folderWatcher = createFolderWatcher({ userData, onNewFiles: (payload) => safeSend('watch:newFiles', payload) });
  undoStore = require('./undo.cjs').createUndoStore({ userData, trashPath: async (p) => { await shell.trashItem(p); } });
  try { await folderWatcher.syncLibraryRoots(library.snapshot().roots.map((r) => r.path)); } catch { /* best-effort */ }
  folderWatcher.start().catch(() => {});
  const { createConvertQueue } = require('./convert-queue.cjs');
  queue = createConvertQueue({
    settings: settingsStore,
    history: historyStore,
    trashPath: async (p) => { await shell.trashItem(p); },
    onUpdate: (s) => {
      safeSend('convert:update', s);
      if ((s.status === 'completed' || s.status === 'cancelled') && s.completed > 0 && library) {
        // Newly produced FLAC/MP3 files (and possibly recycled NCM sources)
        // change what the local library should contain.
        library.rescan().catch(() => {});
      }
    },
  });
  const { createNeteaseService } = require('./netease.cjs');
  netease = createNeteaseService({
    userData,
    settings: settingsStore,
    history: historyStore,
    safeStorage,
    onDownloadUpdate: (s) => {
      safeSend('download:update', s);
      if ((s.status === 'completed' || s.status === 'cancelled') && s.completed > 0 && library) {
        try {
          const dlDir = settingsStore.get().downloadDir;
          if (dlDir) library.addSources({ roots: [dlDir], label: '网易云下载' });
        } catch { /* ignore library sync failure */ }
      }
    },
    onSessionChange: (s) => safeSend('session:changed', s),
  });
  registerMediaProtocol();
  updater = require('./updater.cjs').createUpdater({ app, onStatus: (s) => safeSend('updater:status', s) });
  registerIpc();
  createWindow();
  if (!E2E) setTimeout(() => { try { updater.check().catch(() => {}); } catch { /* ignore */ } }, 5000);
}

function createWindow() {
  const work = screen.getPrimaryDisplay().workAreaSize;
  const width = Math.min(1370, Math.max(1020, work.width - 40));
  const height = Math.min(860, Math.max(700, work.height - 40));
  mainWindow = new BrowserWindow({
    width,
    height,
    minWidth: 1040,
    minHeight: 690,
    show: false,
    frame: false,
    backgroundColor: '#eef3fb',
    title: APP_NAME,
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  mainWindow.once('ready-to-show', () => { mainWindow.show(); });
  mainWindow.on('maximize', () => safeSend('window:maximized', true));
  mainWindow.on('unmaximize', () => safeSend('window:maximized', false));
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.on('close', (event) => {
    if (forceClosing) return;
    const busy = (queue && queue.isBusy()) || (netease && netease.isDownloading());
    if (!busy) return;
    event.preventDefault();
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'question',
      title: '任务正在进行',
      message: '还有转换或下载任务正在进行',
      detail: '退出会取消未完成的任务并清理临时文件。确定要退出吗？',
      buttons: ['继续任务', '仍然退出'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (choice === 1) {
      forceClosing = true;
      try { if (queue) queue.cancel(); } catch { /* ignore */ }
      try { if (netease) netease.cancelDownload(); } catch { /* ignore */ }
      try { if (queue) queue.cleanupTempsSync(); } catch { /* ignore */ }
      try { if (netease) netease.cleanupDownloadTempsSync(); } catch { /* ignore */ }
      mainWindow.destroy();
      app.quit();
    }
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const current = mainWindow && mainWindow.webContents.getURL();
    if (url !== current) event.preventDefault();
  });
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (process.env.OMNI_DEVTOOLS === '1' && input.key === 'F12' && input.type === 'keyDown') {
      mainWindow.webContents.toggleDevTools();
      event.preventDefault();
    }
  });

  const devUrl = process.env.OMNI_DEV_SERVER_URL;
  if (devUrl) mainWindow.loadURL(devUrl);
  else mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
}

process.on('uncaughtException', (err) => {
  try { console.error('[omni] uncaught', err); } catch { /* ignore */ }
});
process.on('unhandledRejection', (err) => {
  try { console.error('[omni] unhandled', err); } catch { /* ignore */ }
});
