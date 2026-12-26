'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const {
  NcmError,
  isAbortError,
  parseNcmHeader,
  decryptAudio,
  writeAudioTags,
  readAudioInfo,
  readTextAuto,
  findLyricPath,
} = require('./ncm.cjs');

function snapshot(state) {
  return JSON.parse(JSON.stringify(state));
}

function cleanText(value, max = 500) {
  if (value === undefined || value === null) return '';
  return String(value).replace(/\0/g, '').trim().slice(0, max);
}

function abortError() {
  const e = new Error('已取消');
  e.name = 'AbortError';
  return e;
}

function friendlyError(err) {
  if (!err) return '未知错误';
  if (err.code === 'ABORT_ERR' || err.name === 'AbortError') return '已取消';
  if (err instanceof NcmError) return err.message;
  const code = err.code || '';
  if (code === 'ENOSPC') return '磁盘空间不足，无法写入输出文件';
  if (code === 'EACCES' || code === 'EPERM') return '没有写入权限，请检查输出目录或文件是否被占用';
  if (code === 'ENOENT') return '文件或目录不存在';
  if (code === 'EROFS') return '目标磁盘为只读，无法写入';
  if (code === 'EBUSY') return '文件正被其他程序占用';
  if (err.message) return String(err.message).slice(0, 300);
  return String(err).slice(0, 300);
}

function uniqueSuffixed(base, reserved) {
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length);
  let n = 1;
  for (;;) {
    const candidate = `${stem} (${n})${ext}`;
    const lower = candidate.toLowerCase();
    if (!reserved.has(lower) && !fs.existsSync(candidate)) return candidate;
    n += 1;
    if (n > 99999) return `${stem} (${Date.now()})${ext}`;
  }
}

/**
 * Choose the final output path according to the conflict policy.
 * Returns null when the existing target should be skipped.
 */
function resolveDestination(sourcePath, format, opts, reserved) {
  const ext = format === 'mp3' ? '.mp3' : '.flac';
  const dir = opts.outputDirMode === 'custom' ? opts.customOutputDir : path.dirname(sourcePath);
  const baseName = path.basename(sourcePath).replace(/\.ncm$/i, '') + ext;
  const base = path.join(dir, baseName);
  const lower = base.toLowerCase();
  const occupied = reserved.has(lower);

  if (opts.conflictPolicy === 'skip') {
    if (occupied || fs.existsSync(base)) return null;
    return base;
  }
  if (opts.conflictPolicy === 'overwrite' && !occupied) {
    return base;
  }
  if (!occupied && !fs.existsSync(base)) return base;
  return uniqueSuffixed(base, reserved);
}

function copyLyricFile(lyricPath, destAudioPath, policy) {
  const lrcTarget = destAudioPath.replace(/\.[^.]+$/, '.lrc');
  if (fs.existsSync(lrcTarget)) {
    if (policy === 'skip') return { copied: false, path: '', message: '目标歌词已存在，已跳过歌词复制' };
    if (policy !== 'overwrite') {
      const ext = path.extname(lrcTarget);
      const stem = lrcTarget.slice(0, -ext.length);
      let n = 1;
      let candidate = `${stem} (${n})${ext}`;
      while (fs.existsSync(candidate)) { n += 1; candidate = `${stem} (${n})${ext}`; }
      fs.copyFileSync(lyricPath, candidate);
      return { copied: true, path: candidate, message: '' };
    }
  }
  fs.copyFileSync(lyricPath, lrcTarget);
  return { copied: true, path: lrcTarget, message: '' };
}

/**
 * Conversion queue. At most one job is active at a time; a job processes a
 * selected subset of discovered tracks with the configured concurrency.
 */
function createConvertQueue({ settings, history, trashPath, onUpdate }) {
  let state = {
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
  let controller = null;
  let jobPromise = null;
  let reserved = new Set();
  const tempFiles = new Set();
  let emitTimer = null;
  let lastEmit = 0;

  function pushNow() {
    state.progress = computeProgress();
    try { onUpdate(snapshot(state)); } catch { /* ignore */ }
  }

  function pushThrottled() {
    const now = Date.now();
    const wait = 70 - (now - lastEmit);
    if (wait <= 0) {
      lastEmit = now;
      pushNow();
      return;
    }
    if (emitTimer) return;
    emitTimer = setTimeout(() => {
      emitTimer = null;
      lastEmit = Date.now();
      pushNow();
    }, wait);
  }

  function computeProgress() {
    if (!state.total) return 0;
    let sum = 0;
    for (const item of Object.values(state.items)) {
      if (item.status === 'success' || item.status === 'failed' || item.status === 'skipped') sum += 1;
      else if (item.status === 'cancelled') sum += 1;
      else sum += Math.max(0, Math.min(0.99, item.progress || 0));
    }
    return Math.min(1, sum / state.total);
  }

  function isBusy() {
    return state.status === 'running';
  }

  function start(items) {
    if (isBusy()) throw new Error('已有转换任务正在进行，请等待完成或取消后再试');
    if (!Array.isArray(items) || items.length === 0) throw new Error('请先选择要转换的歌曲');
    const opts = settings.get();
    if (opts.outputDirMode === 'custom') {
      if (!opts.customOutputDir || !opts.customOutputDir.trim()) throw new Error('请先在转换设置中选择自定义输出目录');
      try { fs.mkdirSync(opts.customOutputDir, { recursive: true }); }
      catch (err) { throw new Error(`无法创建输出目录：${friendlyError(err)}`); }
    }
    const jobId = crypto.randomUUID();
    const jobItems = {};
    const cleanItems = [];
    for (const raw of items) {
      if (!raw || typeof raw.sourcePath !== 'string' || !raw.sourcePath) continue;
      const key = String(raw.key || crypto.createHash('sha1').update(raw.sourcePath.toLowerCase()).digest('hex'));
      if (jobItems[key]) continue;
      const overrides = raw.overrides && typeof raw.overrides === 'object' ? {
        title: raw.overrides.title !== undefined ? cleanText(raw.overrides.title, 300) : undefined,
        artist: raw.overrides.artist !== undefined ? cleanText(raw.overrides.artist, 300) : undefined,
        album: raw.overrides.album !== undefined ? cleanText(raw.overrides.album, 300) : undefined,
      } : null;
      jobItems[key] = {
        key,
        sourcePath: raw.sourcePath,
        status: 'queued',
        stage: 'queued',
        progress: 0,
        outputPath: '',
        message: '',
        error: '',
        warning: '',
        sourceRemoved: false,
        elapsedMs: 0,
        meta: null,
        audio: null,
      };
      cleanItems.push({
        key,
        sourcePath: raw.sourcePath,
        overrides,
        deleteSourceAfter: Boolean(raw.deleteSourceAfter),
        displayTitle: cleanText(raw.title || raw.fileName || path.basename(raw.sourcePath).replace(/\.ncm$/i, ''), 300),
        displayArtist: cleanText(raw.artist || '', 300),
        displayFormat: raw.format === 'mp3' ? 'mp3' : raw.format === 'flac' ? 'flac' : '',
      });
    }
    if (!cleanItems.length) throw new Error('请先选择要转换的歌曲');
    reserved = new Set();
    controller = new AbortController();
    state = {
      jobId,
      status: 'running',
      cancelling: false,
      total: cleanItems.length,
      completed: 0,
      failed: 0,
      skipped: 0,
      cancelled: 0,
      progress: 0,
      startedAt: Date.now(),
      finishedAt: 0,
      items: jobItems,
    };
    lastEmit = Date.now();
    if (emitTimer) { clearTimeout(emitTimer); emitTimer = null; }
    pushNow();
    jobPromise = runJob(cleanItems, opts, jobId).catch((err) => {
      // A bug in the scheduler itself: close the job as failed rather than hanging.
      for (const it of Object.values(state.items)) {
        if (it.status === 'queued' || it.status === 'working') {
          it.status = 'failed';
          it.error = friendlyError(err);
          it.stage = 'done';
        }
      }
      state.failed = Object.values(state.items).filter((x) => x.status === 'failed').length;
      state.status = 'completed';
      state.finishedAt = Date.now();
      pushNow();
    });
    return { jobId };
  }

  async function runJob(items, opts, jobId) {
    const signal = controller.signal;
    const concurrency = Math.max(1, Math.min(8, Number(opts.concurrency) || 3));
    let cursor = 0;
    const workers = [];
    for (let w = 0; w < Math.min(concurrency, items.length); w += 1) {
      workers.push((async () => {
        for (;;) {
          if (signal.aborted) break;
          const index = cursor;
          cursor += 1;
          if (index >= items.length) break;
          await processTask(items[index], state.items[items[index].key], opts, signal);
        }
      })());
    }
    await Promise.all(workers);
    for (const item of Object.values(state.items)) {
      if (item.status === 'queued') {
        item.status = 'cancelled';
        item.stage = 'done';
        item.error = '已取消';
        state.cancelled += 1;
      }
    }
    state.status = signal.aborted ? 'cancelled' : 'completed';
    state.cancelling = false;
    state.finishedAt = Date.now();
    reserved.clear();
    if (emitTimer) { clearTimeout(emitTimer); emitTimer = null; }
    lastEmit = Date.now();
    if (state.jobId === jobId) pushNow();
  }

  function addHistoryFromTask(task, status, extra = {}) {
    if (!history) return;
    const meta = extra.meta || task.meta || null;
    try {
      history.add({
        action: 'convert',
        status,
        title: meta && meta.title ? meta.title : (task._displayTitle || path.basename(task.sourcePath).replace(/\.ncm$/i, '')),
        artist: meta && meta.artist ? meta.artist : (task._displayArtist || ''),
        format: extra.format || task._displayFormat || '',
        sourcePath: task.sourcePath,
        outputPath: task.outputPath || '',
        size: (task.audio && task.audio.fileSize) || 0,
        elapsedMs: task.elapsedMs || 0,
        error: task.error || '',
        warning: task.warning || '',
        ...extra.fields,
      });
    } catch { /* history must not break conversion */ }
  }

  async function processTask(item, task, opts, signal) {
    const started = Date.now();
    task._displayTitle = item.displayTitle;
    task._displayArtist = item.displayArtist;
    task._displayFormat = item.displayFormat;
    let header = null;
    let dest = null;
    let tempPath = null;
    let movedToDest = false;
    let reservedAdded = false;
    let meta = null;

    try {
      task.status = 'working';
      task.stage = 'reading';
      task.progress = 0.01;
      pushThrottled();

      if (!fs.existsSync(task.sourcePath)) throw new NcmError('源文件不存在或已被移动', 'MISSING_SOURCE');
      header = parseNcmHeader(task.sourcePath);
      task._displayFormat = header.format;
      if (signal.aborted) throw abortError();

      const ov = item.overrides || {};
      meta = {
        title: ov.title !== undefined ? cleanText(ov.title, 300) : cleanText(header.title, 300),
        artist: ov.artist !== undefined ? cleanText(ov.artist, 300) : cleanText(header.artist, 300),
        album: ov.album !== undefined ? cleanText(ov.album, 300) : cleanText(header.album, 300),
        durationMs: header.durationMs,
      };

      dest = resolveDestination(task.sourcePath, header.format, opts, reserved);
      if (!dest) {
        task.status = 'skipped';
        task.stage = 'done';
        task.progress = 1;
        task.message = '目标文件已存在，已按“跳过”策略保留现有文件';
        task.warning = task.message;
        state.skipped += 1;
        task.elapsedMs = Date.now() - started;
        addHistoryFromTask(task, 'skipped', { meta, format: header.format });
        return;
      }
      reserved.add(dest.toLowerCase());
      reservedAdded = true;
      task.outputPath = dest;
      task.meta = { ...meta };

      await fsp.mkdir(path.dirname(dest), { recursive: true });
      const destExt = path.extname(dest);
      tempPath = path.join(
        path.dirname(dest),
        `.${path.basename(dest).slice(0, -destExt.length)}.omni-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp${destExt}`,
      );
      tempFiles.add(tempPath);

      task.stage = 'decrypting';
      task.progress = 0.03;
      pushThrottled();
      await decryptAudio(header, tempPath, {
        signal,
        onProgress: (p) => {
          task.progress = 0.04 + p * 0.82;
          pushThrottled();
        },
      });
      if (signal.aborted) throw abortError();

      const mode = opts.lyricsMode || 'copy';
      let lyricPath = null;
      if (mode !== 'off') lyricPath = findLyricPath(task.sourcePath);
      let lyricText = null;
      const warnings = [...(header.warnings || [])];
      if (lyricPath && (mode === 'embed' || mode === 'both')) {
        try { lyricText = readTextAuto(lyricPath); }
        catch (err) { warnings.push(`歌词读取失败：${friendlyError(err)}`); }
      }

      task.stage = 'tagging';
      task.progress = 0.9;
      pushThrottled();
      writeAudioTags(tempPath, {
        title: meta.title,
        artist: meta.artist,
        album: meta.album,
        cover: header.cover && header.cover.data ? { data: header.cover.data, mime: header.cover.mime } : null,
        ...(lyricText !== null ? { lyrics: lyricText } : {}),
      });
      const audioInfo = readAudioInfo(tempPath);
      if (!audioInfo) throw new NcmError('解密后的音频无法读取，输出可能已损坏', 'BAD_AUDIO');
      if (signal.aborted) throw abortError();

      task.stage = 'finalizing';
      task.progress = 0.97;
      pushThrottled();

      if (fs.existsSync(dest)) {
        if (opts.conflictPolicy === 'overwrite') await fsp.rm(dest, { force: true });
        else throw new NcmError('目标文件已存在（转换期间被占用），请重试', 'DEST_CONFLICT');
      }
      await fsp.rename(tempPath, dest);
      tempFiles.delete(tempPath);
      tempPath = null;
      movedToDest = true;

      if (lyricPath && (mode === 'copy' || mode === 'both')) {
        try {
          const copied = copyLyricFile(lyricPath, dest, opts.conflictPolicy);
          if (copied.message) warnings.push(copied.message);
          task.lyricPath = copied.path || '';
        } catch (err) {
          warnings.push(`音频已转换，但歌词复制失败：${friendlyError(err)}`);
        }
      } else if (lyricText !== null) {
        task.lyricPath = 'embedded';
      }

      if (!opts.keepOriginal || item.deleteSourceAfter) {
        try {
          if (typeof trashPath === 'function') await trashPath(task.sourcePath);
          else throw new Error('回收站组件不可用');
          task.sourceRemoved = true;
        } catch (err) {
          warnings.push(`音频已转换，但原文件移入回收站失败：${friendlyError(err)}`);
        }
      }

      task.status = 'success';
      task.stage = 'done';
      task.progress = 1;
      task.warning = warnings.join('；');
      task.meta = {
        title: meta.title,
        artist: meta.artist,
        album: meta.album,
        durationMs: audioInfo.durationMs || meta.durationMs,
      };
      task.audio = {
        durationMs: audioInfo.durationMs,
        sampleRate: audioInfo.sampleRate,
        channels: audioInfo.channels,
        bitsPerSample: audioInfo.bitsPerSample,
        bitrate: audioInfo.bitrate,
        fileSize: audioInfo.fileSize,
        container: audioInfo.container,
      };
      state.completed += 1;
      task.elapsedMs = Date.now() - started;
      addHistoryFromTask(task, 'success', { meta, format: header.format });
    } catch (err) {
      if (tempPath) {
        try { await fsp.rm(tempPath, { force: true }); } catch { /* ignore */ }
        tempFiles.delete(tempPath);
      }
      if (movedToDest && dest) {
        // Only reached if something after the rename failed unexpectedly.
        try { await fsp.rm(dest, { force: true }); } catch { /* ignore */ }
      }
      if (dest && reservedAdded && !movedToDest) reserved.delete(dest.toLowerCase());
      if (signal.aborted || isAbortError(err)) {
        task.status = 'cancelled';
        task.stage = 'done';
        task.error = '已取消';
        task.message = '已取消';
        state.cancelled += 1;
      } else {
        task.status = 'failed';
        task.stage = 'done';
        task.error = friendlyError(err);
        task.message = task.error;
        state.failed += 1;
        task.elapsedMs = Date.now() - started;
        addHistoryFromTask(task, 'failed', { meta: meta || task.meta, format: header && header.format });
      }
    } finally {
      if (task.status === 'success' && dest) reserved.add(dest.toLowerCase());
      task.elapsedMs = task.elapsedMs || Date.now() - started;
      if (state.jobId) {
        pushThrottled();
      }
    }
  }

  function cancel(jobId) {
    if (!controller || state.status !== 'running') return false;
    if (jobId && jobId !== state.jobId) return false;
    if (!state.cancelling) {
      state.cancelling = true;
      pushNow();
    }
    controller.abort();
    return true;
  }

  function cleanupTempsSync() {
    for (const file of tempFiles) {
      try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
    }
    tempFiles.clear();
  }

  function getState() {
    return snapshot(state);
  }

  function waitForIdle() {
    return jobPromise || Promise.resolve();
  }

  return {
    start,
    cancel,
    isBusy,
    getState,
    waitForIdle,
    cleanupTempsSync,
  };
}

module.exports = { createConvertQueue, resolveDestination, friendlyError };
