'use strict';

/**
 * Local media utilities powered by a bundled static ffmpeg binary:
 *   - probe / scan dragged audio & video files
 *   - audio clip trimming with a chosen output format
 *   - extracting audio from video (optionally trimming before conversion)
 *
 * Nothing leaves this machine.
 */

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { spawn } = require('node:child_process');

const AUDIO_EXTS = new Set(['.flac', '.mp3', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.wma', '.aiff', '.aif', '.ape']);
const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.mov', '.avi', '.webm', '.ts', '.m4v', '.wmv', '.flv', '.mpg', '.mpeg', '.3gp']);
const OUTPUT_FORMATS = {
  mp3: { ext: '.mp3', codec: ['-c:a', 'libmp3lame'], bitrate: true, label: 'MP3' },
  flac: { ext: '.flac', codec: ['-c:a', 'flac', '-compression_level', '5'], bitrate: false, label: 'FLAC' },
  wav: { ext: '.wav', codec: ['-c:a', 'pcm_s16le'], bitrate: false, label: 'WAV' },
  m4a: { ext: '.m4a', codec: ['-c:a', 'aac'], bitrate: true, label: 'M4A' },
  aac: { ext: '.aac', codec: ['-c:a', 'aac'], bitrate: true, label: 'AAC' },
  ogg: { ext: '.ogg', codec: ['-c:a', 'libvorbis', '-q:a', '6'], bitrate: false, label: 'OGG' },
  opus: { ext: '.opus', codec: ['-c:a', 'libopus'], bitrate: true, label: 'Opus' },
};
const DEFAULT_BITRATES = { mp3: '320k', m4a: '256k', aac: '256k', opus: '160k' };

function kindOfExt(ext) {
  const e = String(ext || '').toLowerCase();
  if (VIDEO_EXTS.has(e)) return 'video';
  if (AUDIO_EXTS.has(e)) return 'audio';
  return '';
}

function parseDurationSeconds(text) {
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(String(text || ''));
  if (!m) return 0;
  return Math.max(0, Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]));
}

function parseProbeStderr(stderr) {
  const text = String(stderr || '');
  const durSec = parseDurationSeconds(text);
  const audioLine = /Stream\s+#\d+:\d+[^\r\n]*Audio:\s*([^\r\n]+)/i.exec(text);
  const videoLine = /Stream\s+#\d+:\d+[^\r\n]*Video:\s*([^\r\n]+)/i.exec(text);
  const audioCodec = audioLine ? (audioLine[1].split(/[,\s]+/)[0] || '') : '';
  const videoCodec = videoLine ? (videoLine[1].split(/[,\s]+/)[0] || '') : '';
  return { durationMs: Math.round(durSec * 1000), hasAudio: Boolean(audioLine), audioCodec, hasVideo: Boolean(videoLine), videoCodec };
}

function runProcess(exe, args, { onStdout, timeoutMs = 30 * 60 * 1000 } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (err) { reject(err); return; }
    let stdout = ''; let stderr = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } reject(new Error('处理超时，请尝试缩小剪切范围或更换输出格式')); }, timeoutMs);
    child.stdout.on('data', (d) => { const s = d.toString(); stdout += s; if (onStdout) { try { onStdout(s); } catch { /* ignore */ } } });
    child.stderr.on('data', (d) => { stderr += d.toString(); if (stderr.length > 30000) stderr = stderr.slice(-20000); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

function createMediaTools({ getFfmpegPath }) {
  const probeCache = new Map();

  async function probe(filePath) {
    const abs = path.resolve(String(filePath || ''));
    let st;
    try { st = await fsp.stat(abs); } catch { throw new Error('文件不存在或无法访问'); }
    if (!st.isFile()) throw new Error('不是文件');
    const kind = kindOfExt(path.extname(abs));
    if (!kind) throw new Error(`不支持的文件类型：${path.basename(abs)}`);
    const cacheKey = `${abs.toLowerCase()}|${st.size}|${st.mtimeMs}`;
    if (probeCache.has(cacheKey)) return { ...probeCache.get(cacheKey), path: abs, fileName: path.basename(abs), size: st.size, kind };
    const exe = getFfmpegPath();
    const res = await runProcess(exe, ['-hide_banner', '-nostdin', '-i', abs], { timeoutMs: 30000 });
    // ffmpeg exits with 1 when only asked to print info; stderr still contains the probe.
    const info = parseProbeStderr(res.stderr);
    const item = {
      path: abs, fileName: path.basename(abs), size: st.size, ext: path.extname(abs).toLowerCase(),
      kind, durationMs: info.durationMs, hasAudio: info.hasAudio, hasVideo: info.hasVideo,
      audioCodec: info.audioCodec, videoCodec: info.videoCodec,
    };
    probeCache.set(cacheKey, item);
    return item;
  }

  async function collectFiles(inputPaths) {
    const out = []; const seen = new Set(); const skipped = [];
    async function visit(p) {
      const abs = path.resolve(String(p || ''));
      let st; try { st = await fsp.stat(abs); } catch { skipped.push({ path: abs, reason: '无法访问' }); return; }
      if (st.isFile()) {
        const kind = kindOfExt(path.extname(abs));
        if (kind) {
          const lower = abs.toLowerCase();
          if (!seen.has(lower)) { seen.add(lower); out.push({ path: abs, kind }); }
        } else skipped.push({ path: abs, reason: '不是音频或视频' });
        return;
      }
      if (!st.isDirectory()) return;
      let entries; try { entries = await fsp.readdir(abs, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.isSymbolicLink()) continue;
        if (e.isDirectory()) {
          if (['node_modules', '.git', 'node_modules', 'cache'].includes(e.name.toLowerCase())) continue;
          if (out.length >= 2000) return;
          await visit(path.join(abs, e.name));
        } else if (e.isFile() && kindOfExt(path.extname(e.name))) {
          const full = path.join(abs, e.name); const lower = full.toLowerCase();
          if (!seen.has(lower)) { seen.add(lower); out.push({ path: full, kind: kindOfExt(path.extname(e.name)) }); }
        }
      }
    }
    for (const p of inputPaths || []) { if (out.length >= 2000) break; await visit(p); }
    return { files: out, skipped };
  }

  async function scan(inputPaths) {
    const { files, skipped } = await collectFiles(inputPaths);
    const items = []; const errors = [];
    for (const f of files) {
      try { items.push(await probe(f.path)); }
      catch (err) { errors.push({ path: f.path, error: (err && err.message) || String(err) }); }
    }
    return { items, skipped, errors, truncated: files.length >= 2000 };
  }

  function uniqueOutputPath(dir, stem, ext) {
    let candidate = path.join(dir, `${stem}${ext}`);
    let n = 1;
    while (fs.existsSync(candidate)) { candidate = path.join(dir, `${stem} (${n})${ext}`); n += 1; }
    return candidate;
  }

  function safeStem(name) {
    return String(name || 'audio').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').replace(/[. ]+$/g, '').trim().slice(0, 120) || 'audio';
  }

  async function render({ inputPath, startSec, endSec, format = 'mp3', bitrate = '', keepSource = true, label = '剪切', mode = 'audio' } = {}, onProgress) {
    const abs = path.resolve(String(inputPath || ''));
    if (!fs.existsSync(abs)) throw new Error('源文件不存在或已被移动');
    const fmt = String(format || 'mp3').toLowerCase();
    const spec = OUTPUT_FORMATS[fmt];
    if (!spec) throw new Error('不支持的输出格式');
    const info = await probe(abs);
    if (!info.hasAudio) throw new Error('这个文件里没有音频流，无法转换');
    if (info.kind === 'audio' && info.durationMs <= 0) throw new Error('无法读取音频时长');
    const totalSec = info.durationMs > 0 ? info.durationMs / 1000 : 0;
    let start = Math.max(0, Number(startSec) || 0);
    let end = endSec === undefined || endSec === null || endSec === '' ? totalSec : Number(endSec);
    if (!Number.isFinite(end) || end <= 0) end = totalSec;
    if (!Number.isFinite(start) || start < 0) start = 0;
    if (totalSec > 0) { start = Math.min(start, totalSec); end = Math.min(end, totalSec); }
    if (!(end > start + 0.05)) throw new Error('结束时间必须大于开始时间');
    const dur = end - start;
    const dir = path.dirname(abs);
    const base = safeStem(path.basename(abs, path.extname(abs)));
    const outStem = safeStem(`${base} - ${label}`);
    const outPath = uniqueOutputPath(dir, outStem, spec.ext);
    const args = ['-hide_banner', '-nostdin', '-y', '-i', abs];
    if (start > 0.001) args.push('-ss', String(start));
    args.push('-t', String(dur), '-vn', '-sn', '-dn', '-map', '0:a:0', '-map_metadata', '0', ...spec.codec);
    if (spec.bitrate) {
      const b = String(bitrate || '').trim() || DEFAULT_BITRATES[fmt] || '192k';
      if (!/^\d{2,3}k$/.test(b)) throw new Error('码率格式无效');
      args.push('-b:a', b);
    }
    if (fmt === 'm4a') args.push('-movflags', '+faststart');
    if (fmt === 'aac') args.push('-f', 'adts');
    args.push('-progress', 'pipe:1', '-nostats', outPath);
    const started = Date.now();
    const res = await runProcess(getFfmpegPath(), args, {
      timeoutMs: 30 * 60 * 1000,
      onStdout: (chunk) => {
        if (typeof onProgress !== 'function') return;
        const m = /out_time_(?:us|ms)=(\d+)/g; let hit; let us = 0;
        while ((hit = m.exec(chunk))) us = Math.max(us, Number(hit[1]) || 0);
        if (us > 0) onProgress(Math.max(0, Math.min(1, us / 1e6 / dur)));
      },
    });
    if (res.code !== 0) {
      try { if (fs.existsSync(outPath)) fs.unlinkSync(outPath); } catch { /* ignore */ }
      const tail = res.stderr.split(/\r?\n/).filter(Boolean).slice(-3).join('；');
      throw new Error(`ffmpeg 处理失败：${tail || '未知错误'}`);
    }
    let st; try { st = await fsp.stat(outPath); } catch { throw new Error('ffmpeg 没有生成输出文件'); }
    if (!st.size) throw new Error('输出文件为空');
    return {
      outputPath: outPath, fileName: path.basename(outPath), format: fmt, size: st.size,
      startSec: start, endSec: end, durationMs: Math.round(dur * 1000), sourceKept: Boolean(keepSource),
      inputPath: abs, inputKind: info.kind, mode, elapsedMs: Date.now() - started,
    };
  }

  return {
    probe, scan, render, OUTPUT_FORMATS, DEFAULT_BITRATES,
    _parseProbeStderr: parseProbeStderr,
  };
}

module.exports = { createMediaTools, parseDurationSeconds, parseProbeStderr, OUTPUT_FORMATS };
