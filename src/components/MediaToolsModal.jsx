import { useEffect, useMemo, useRef, useState } from 'react';
import { Scissors, Film, FolderOpen, FilePlus2, CheckCircle2, AlertCircle, Play, Music2, Video, X } from 'lucide-react';
import { Modal, ModalHeader } from './Modal';
import { Switch, Select, Spinner, ProgressBar } from './controls';
import { cx, formatBytes, formatDuration } from '../lib/format';

const FORMAT_OPTIONS = [
  { value: 'mp3', label: 'MP3（通用）' }, { value: 'flac', label: 'FLAC（无损）' },
  { value: 'wav', label: 'WAV（无损未压缩）' }, { value: 'm4a', label: 'M4A (AAC)' },
  { value: 'aac', label: 'AAC' }, { value: 'ogg', label: 'OGG Vorbis' }, { value: 'opus', label: 'Opus' },
];
const BITRATES = {
  mp3: ['128k', '192k', '256k', '320k'], m4a: ['128k', '192k', '256k', '320k'], aac: ['96k', '128k', '192k', '256k'], opus: ['64k', '96k', '128k', '160k', '192k'],
};
const DEFAULT_BITRATE = { mp3: '320k', m4a: '256k', aac: '256k', opus: '160k' };
const TRIM_MODES = [
  { value: 'audio', label: '剪切音频片段' },
  { value: 'video-before', label: '先剪视频片段，再转成音频' },
];

function fmtRange(sec) {
  const n = Math.max(0, Number(sec) || 0);
  return `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, '0')}`;
}

export default function MediaToolsModal({ open, mode = 'trim', initialPaths = [], requestId = 0, onClose, toast }) {
  const [toolMode, setToolMode] = useState(mode);
  const [items, setItems] = useState([]);
  const [selectedPath, setSelectedPath] = useState('');
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState('');
  const [format, setFormat] = useState('mp3');
  const [bitrate, setBitrate] = useState('320k');
  const [keepSource, setKeepSource] = useState(true);
  const [videoTrimMode, setVideoTrimMode] = useState('none');
  const [startSec, setStartSec] = useState('0');
  const [endSec, setEndSec] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState(null);
  const jobRef = useRef('');

  useEffect(() => {
    if (!open) return;
    setToolMode(mode); setResult(null); setError(''); setProgress(0); setBusy(false);
    setFormat('mp3'); setBitrate('320k'); setKeepSource(true); setVideoTrimMode('none');
    if (initialPaths && initialPaths.length) scanPaths(initialPaths, true);
    else { setItems([]); setSelectedPath(''); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, requestId, mode]);

  useEffect(() => {
    if (!open || !window.omni.media || typeof window.omni.media.onProgress !== 'function') return undefined;
    return window.omni.media.onProgress((p) => { if (p && p.jobId === jobRef.current) setProgress(Math.max(0, Math.min(1, Number(p.progress) || 0))); });
  }, [open]);

  const usable = useMemo(() => items.filter((it) => toolMode === 'video' ? it.kind === 'video' && it.hasAudio : it.kind === 'audio'), [items, toolMode]);
  const selected = usable.find((it) => it.path === selectedPath) || null;

  useEffect(() => {
    if (!usable.length) { setSelectedPath(''); return; }
    if (!usable.some((it) => it.path === selectedPath)) setSelectedPath(usable[0].path);
  }, [usable, selectedPath]);

  useEffect(() => {
    if (!selected) return;
    setStartSec('0');
    setEndSec(selected.durationMs > 0 ? String(Math.round(selected.durationMs / 10) / 100) : '');
    setResult(null);
    setError('');
  }, [selectedPath, toolMode]);

  async function scanPaths(paths, replace = false) {
    if (!paths || !paths.length) return;
    setScanning(true); setError('');
    try {
      const res = await window.omni.media.scan(paths);
      setItems((prev) => {
        const base = replace ? [] : [...prev];
        const seen = new Set(base.map((x) => x.path.toLowerCase()));
        for (const it of res.items || []) if (!seen.has(it.path.toLowerCase())) { seen.add(it.path.toLowerCase()); base.push(it); }
        return base;
      });
      if (!(res.items || []).length) setError('没有找到可用的音频或视频文件');
      else if ((res.errors || []).length) setError(`${res.errors.length} 个文件无法读取，已跳过`);
    } catch (err) { setError(err.message || '扫描媒体文件失败'); }
    finally { setScanning(false); }
  }
  async function pickFiles() {
    try { const paths = await window.omni.dialog.pickMediaFiles(); if (paths.length) await scanPaths(paths, !items.length); }
    catch (err) { toast && toast(err.message || '无法打开文件选择器', 'error'); }
  }
  async function pickFolders() {
    try { const paths = await window.omni.dialog.pickFolders(); if (paths.length) await scanPaths(paths, !items.length); }
    catch (err) { toast && toast(err.message || '无法打开文件夹选择器', 'error'); }
  }
  function changeFormat(v) { setFormat(v); setBitrate(DEFAULT_BITRATE[v] || ''); }
  async function start() {
    if (!selected || busy) return;
    const needsTrim = toolMode === 'trim' || videoTrimMode !== 'none';
    const start = Number(startSec) || 0; const end = Number(endSec) || 0;
    const total = selected.durationMs / 1000;
    if (needsTrim) {
      if (!Number.isFinite(start) || start < 0) { setError('开始时间必须是不小于 0 的秒数'); return; }
      if (!Number.isFinite(end) || end <= start) { setError('结束时间必须大于开始时间'); return; }
      if (total > 0 && start >= total) { setError('开始时间已经超过音频长度'); return; }
    }
    const jobId = `media-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`; jobRef.current = jobId;
    setBusy(true); setProgress(0); setError(''); setResult(null);
    try {
      const res = await window.omni.media.process({
        jobId, inputPath: selected.path, kind: toolMode === 'video' ? 'video' : 'audio',
        trimMode: toolMode === 'trim' ? 'audio' : videoTrimMode,
        startSec: needsTrim ? start : 0, endSec: needsTrim ? end : undefined,
        format, bitrate, keepSource,
      });
      setResult(res);
      toast && toast(toolMode === 'video' ? `已提取音频：${res.fileName}` : `已剪切并导出：${res.fileName}`, res.warning ? 'info' : 'success');
      if (res.sourceRemoved) setItems((prev) => prev.filter((it) => it.path !== selected.path));
    } catch (err) { setError(err.message || '处理失败'); toast && toast(err.message || '处理失败', 'error'); }
    finally { setBusy(false); }
  }

  if (!open) return null;
  const trimNeeded = toolMode === 'trim' || videoTrimMode !== 'none';
  const rates = BITRATES[format] || [];
  const title = toolMode === 'video' ? '视频提取音频' : '音频剪切片段';
  return (
    <Modal open={open} onClose={busy ? () => {} : onClose} width={800} className="media-tools-modal" labelledBy="media-tools-title">
      <ModalHeader icon={toolMode === 'video' ? Film : Scissors} id="media-tools-title" title={title}
        subtitle={toolMode === 'video' ? '检测到视频后提取里面的音频，可先剪切再转换；输出保存在源视频同目录。' : '从音频里截取一段做铃声或试听片段；先选文件，再设置起止时间和导出格式。'}
        onClose={busy ? () => {} : onClose} />
      <div className="mt-body">
        <div className="mt-source-row">
          <span className="mt-source-label">添加来源</span>
          <button type="button" className="btn btn-soft btn-sm" onClick={pickFiles} disabled={busy || scanning}><FilePlus2 size={14} /> 选择文件</button>
          <button type="button" className="btn btn-soft btn-sm" onClick={pickFolders} disabled={busy || scanning}><FolderOpen size={14} /> 选择文件夹</button>
          <span className="mt-drop-hint">也可以直接把{ toolMode === 'video' ? '视频文件' : '音频文件' }拖到窗口里</span>
          {scanning ? <span className="mt-scanning"><Spinner size={14} /> 正在读取媒体信息…</span> : null}
        </div>
        {items.length > 0 ? (
          <div className="mt-list">
            {items.map((it) => {
              const ok = toolMode === 'video' ? it.kind === 'video' && it.hasAudio : it.kind === 'audio';
              return (
                <label key={it.path} className={cx('mt-item', selectedPath === it.path && 'is-selected', !ok && 'is-disabled')} title={it.path}>
                  <input type="radio" name="mt-file" disabled={!ok || busy} checked={selectedPath === it.path} onChange={() => { setSelectedPath(it.path); setError(''); setResult(null); }} />
                  <span className="mt-kind">{it.kind === 'video' ? <Film size={16} /> : <Music2 size={16} />}</span>
                  <span className="mt-item-main">
                    <b>{it.fileName}</b>
                    <span>{it.kind === 'video' ? `视频${it.videoCodec ? ` ${it.videoCodec}` : ''}` : '音频'} · {formatDuration(it.durationMs)} · {formatBytes(it.size)}{it.kind === 'video' && !it.hasAudio ? ' · 没有音频流，不能提取' : ''}</span>
                  </span>
                </label>
              );
            })}
          </div>
        ) : (
          <div className="mt-empty">
            {scanning ? <Spinner size={22} /> : toolMode === 'video' ? <Film size={26} /> : <Scissors size={26} />}
            <b>{scanning ? '正在扫描…' : toolMode === 'video' ? '还没有添加视频' : '还没有添加音频'}</b>
            <span>点击「选择文件」或「选择文件夹」，也可以把{ toolMode === 'video' ? '视频' : '音频' }拖进窗口。</span>
          </div>
        )}
        {error ? <div className="mt-error"><AlertCircle size={14} /> {error}</div> : null}
        {selected ? (
          <div className="mt-options">
            <div className="mt-selected-info"><b>{selected.fileName}</b><span>{toolMode === 'video' ? '视频路径' : '音频路径'}：{selected.path}</span></div>
            <div className="mt-grid">
              <label className="mt-field">
                <span>输出格式</span>
                <Select value={format} options={FORMAT_OPTIONS} onChange={changeFormat} disabled={busy} ariaLabel="输出格式" />
              </label>
              {rates.length ? (
                <label className="mt-field">
                  <span>码率</span>
                  <Select value={bitrate} options={rates.map((r) => ({ value: r, label: r.replace('k', ' kbps') }))} onChange={setBitrate} disabled={busy} ariaLabel="输出码率" />
                </label>
              ) : null}
              {toolMode === 'video' ? (
                <label className="mt-field mt-field-wide">
                  <span>剪切方式</span>
                  <Select value={videoTrimMode} options={[{ value: 'none', label: '不剪切，提取整段音频' }, ...TRIM_MODES]} onChange={setVideoTrimMode} disabled={busy} ariaLabel="视频剪切方式" />
                </label>
              ) : null}
            </div>
            {trimNeeded ? (
              <div className="mt-trim-row">
                <label className="mt-field"><span>开始时间（秒）</span><input className="text-input" type="number" min="0" step="0.1" value={startSec} onChange={(e) => setStartSec(e.target.value)} disabled={busy} /></label>
                <label className="mt-field"><span>结束时间（秒）</span><input className="text-input" type="number" min="0" step="0.1" value={endSec} onChange={(e) => setEndSec(e.target.value)} disabled={busy} /></label>
                <div className="mt-range-note"><span>原长度 <b>{formatDuration(selected.durationMs)}</b></span><span>片段 <b>{fmtRange(Number(endSec) - Number(startSec))}</b></span></div>
              </div>
            ) : null}
            <div className="mt-keep-row">
              <div><b>保留源文件</b><span>{keepSource ? '导出后源文件保持不动。' : `导出成功后将把源${selected.kind === 'video' ? '视频' : '音频'}移入 Windows 回收站（可恢复）。`}</span></div>
              <Switch checked={keepSource} onChange={setKeepSource} disabled={busy} ariaLabel="保留源文件" />
            </div>
            {busy ? <div className="mt-progress"><div><Spinner size={15} /> 正在处理音频… {Math.round(progress * 100)}%</div><ProgressBar value={progress} height={6} /></div> : null}
            {result ? (
              <div className="mt-result">
                <CheckCircle2 size={18} />
                <div><b>已导出：{result.fileName}</b><span>{formatDuration(result.durationMs)} · {formatBytes(result.size)} · 保存在原文件同目录</span></div>
                <button type="button" className="btn btn-soft btn-sm" onClick={() => window.omni.shell.showItemInFolder(result.outputPath)}><FolderOpen size={14} /> 打开位置</button>
              </div>
            ) : null}
            <div className="mt-footer">
              <span>{toolMode === 'video' ? '只提取音频，不保留视频画面；输出格式可选 MP3 / FLAC / WAV / M4A 等。' : '输出保存在源音频同目录，重名自动加序号，不覆盖已有文件。'}</span>
              <div>
                <button type="button" className="btn btn-soft" onClick={onClose} disabled={busy}>关闭</button>
                <button type="button" className="btn btn-primary" onClick={start} disabled={busy || scanning}>
                  {busy ? <Spinner size={15} /> : toolMode === 'video' ? <Film size={15} /> : <Scissors size={15} />}
                  {busy ? '正在处理…' : toolMode === 'video' ? (videoTrimMode === 'none' ? '提取音频' : '剪切并提取音频') : '剪切并导出'}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
