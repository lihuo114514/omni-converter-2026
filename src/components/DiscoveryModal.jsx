import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Radar, HardDrive, FolderOpen, FolderPlus, Search, ChevronRight, ChevronDown, X,
  CheckCircle2, AlertTriangle, ShieldCheck, ListMusic, RefreshCw, Info, FolderSearch,
  Music2, Clock3,
} from 'lucide-react';
import { Modal, ModalHeader } from './Modal';
import { CheckBox, Spinner, ProgressBar } from './controls';
import {
  cx, formatBytes, formatDuration, formatFormat, formatTone,
} from '../lib/format';

function fmtSummary(songs) {
  const counts = new Map();
  for (const s of songs) counts.set(s.format, (counts.get(s.format) || 0) + 1);
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([fmt, n]) => `${String(fmt).toUpperCase()} ×${n}`)
    .join(' · ');
}

export default function DiscoveryModal({ open, onClose, minDurationSec = 60, onConfirm, toast }) {
  const [step, setStep] = useState('setup');
  const [scope, setScope] = useState('full');
  const [detected, setDetected] = useState(null);
  const [detectedLoading, setDetectedLoading] = useState(false);
  const [chosenPaths, setChosenPaths] = useState(() => new Set());
  const [customPaths, setCustomPaths] = useState([]);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [selectedKeys, setSelectedKeys] = useState(() => new Set());
  const [expanded, setExpanded] = useState(() => new Set());
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const jobIdRef = useRef(null);
  const awaitingRef = useRef(false);

  useEffect(() => {
    if (!open) return undefined;
    setStep('setup'); setProgress(null); setError(''); setResult(null); setQuery('');
    setSelectedKeys(new Set()); setExpanded(new Set()); setChosenPaths(new Set()); setCustomPaths([]);
    setAdding(false); setCancelling(false); jobIdRef.current = null; awaitingRef.current = false;
    setDetectedLoading(true);
    let alive = true;
    window.omni.discovery.detectNetease().then((r) => {
      if (!alive) return;
      setDetected(r || { installed: false, paths: [] });
    }).catch(() => { if (alive) setDetected({ installed: false, paths: [] }); })
      .finally(() => { if (alive) setDetectedLoading(false); });
    return () => { alive = false; };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const off = window.omni.discovery.onEvent((ev) => {
      if (!ev) return;
      if (jobIdRef.current && ev.jobId !== jobIdRef.current && !awaitingRef.current) return;
      if (!awaitingRef.current && !jobIdRef.current) return;
      if (!jobIdRef.current) jobIdRef.current = ev.jobId;
      if (ev.type === 'progress') {
        setProgress(ev.progress || null);
      } else if (ev.type === 'done') {
        awaitingRef.current = false; jobIdRef.current = null;
        setProgress(null); setResult(ev.result); setStep('results');
        setSelectedKeys(new Set()); setExpanded(new Set()); setQuery(''); setCancelling(false);
      } else if (ev.type === 'cancelled') {
        awaitingRef.current = false; jobIdRef.current = null;
        setProgress(null); setCancelling(false); setStep('setup');
      } else if (ev.type === 'error') {
        awaitingRef.current = false; jobIdRef.current = null;
        setProgress(null); setError(ev.message || '检索失败'); setCancelling(false); setStep('error');
      }
    });
    return off;
  }, [open]);

  const scanPaths = useMemo(() => Array.from(chosenPaths), [chosenPaths]);
  const allSongs = useMemo(() => (result ? result.folders.flatMap((f) => f.songs) : []), [result]);
  const q = query.trim().toLowerCase();
  const visibleFolders = useMemo(() => {
    if (!result) return [];
    return result.folders.map((f) => {
      const folderHit = f.path.toLowerCase().includes(q);
      const songs = q && !folderHit
        ? f.songs.filter((s) => `${s.title} ${s.artist} ${s.album} ${s.fileName}`.toLowerCase().includes(q))
        : f.songs;
      return { ...f, visibleSongs: songs, hit: !q || folderHit || songs.length > 0 };
    }).filter((f) => f.hit);
  }, [result, q]);
  const visibleSongs = useMemo(() => visibleFolders.flatMap((f) => f.visibleSongs), [visibleFolders]);
  const selectedCount = selectedKeys.size;
  const allVisibleSelected = visibleSongs.length > 0 && visibleSongs.every((s) => selectedKeys.has(s.key));
  const someVisibleSelected = visibleSongs.some((s) => selectedKeys.has(s.key)) && !allVisibleSelected;

  function togglePath(path) {
    setChosenPaths((prev) => { const n = new Set(prev); if (n.has(path)) n.delete(path); else n.add(path); return n; });
  }

  async function addCustomFolders() {
    try {
      const picked = await window.omni.dialog.pickFolders();
      if (!picked || !picked.length) return;
      setCustomPaths((prev) => Array.from(new Set([...prev, ...picked])));
      setChosenPaths((prev) => { const n = new Set(prev); for (const p of picked) n.add(p); return n; });
    } catch (err) { toast && toast(err.message || '无法选择文件夹', 'error'); }
  }

  function removeCustomPath(path) {
    setCustomPaths((prev) => prev.filter((p) => p !== path));
    setChosenPaths((prev) => { const n = new Set(prev); n.delete(path); return n; });
  }

  async function startScan() {
    const paths = Array.from(chosenPaths);
    if (scope === 'paths' && !paths.length) { toast && toast('请至少勾选一个要扫描的文件夹', 'info'); return; }
    setError(''); setProgress(null); setResult(null); setCancelling(false); setStep('scanning');
    awaitingRef.current = true; jobIdRef.current = null;
    try {
      const { jobId } = await window.omni.discovery.start({ scope, paths });
      if (!jobIdRef.current) jobIdRef.current = jobId;
      awaitingRef.current = false;
    } catch (err) {
      awaitingRef.current = false; jobIdRef.current = null; setCancelling(false);
      setError(err.message || '无法开始检索'); setStep('error');
    }
  }

  async function cancelScan(closeAfter = false) {
    const jobId = jobIdRef.current;
    if (jobId) {
      setCancelling(true);
      try { await window.omni.discovery.cancel(jobId); } catch { /* ignore */ }
      if (closeAfter) onClose();
    } else if (closeAfter) onClose();
  }

  function handleClose() {
    if (step === 'scanning') { cancelScan(true); return; }
    onClose();
  }

  function toggleFolder(folder) {
    const all = folder.songs.every((s) => selectedKeys.has(s.key));
    setSelectedKeys((prev) => {
      const n = new Set(prev);
      for (const s of folder.songs) { if (all) n.delete(s.key); else n.add(s.key); }
      return n;
    });
  }

  function toggleSong(key) {
    setSelectedKeys((prev) => { const n = new Set(prev); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  }

  function toggleAllVisible(checked) {
    setSelectedKeys((prev) => {
      const n = new Set(prev);
      for (const s of visibleSongs) { if (checked) n.add(s.key); else n.delete(s.key); }
      return n;
    });
  }

  function toggleExpand(key) {
    setExpanded((prev) => { const n = new Set(prev); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  }

  async function handleConfirm() {
    if (!selectedKeys.size || adding) return;
    setAdding(true);
    try {
      const roots = []; const files = []; const ncmPaths = [];
      for (const f of result.folders) {
        const full = f.songs.length > 0 && f.songs.every((s) => selectedKeys.has(s.key));
        if (full) roots.push(f.path);
        for (const s of f.songs) {
          if (!selectedKeys.has(s.key)) continue;
          if (String(s.format).toLowerCase() === 'ncm') ncmPaths.push(s.path);
          else if (!full) files.push(s.path);
        }
      }
      await window.omni.library.addSources({ roots, files, label: '自动检索' });
      await onConfirm({ roots, files, ncmPaths, selectedCount });
      onClose();
    } catch (err) {
      toast && toast(err.message || '导入所选歌曲失败', 'error');
    } finally { setAdding(false); }
  }

  if (!open) return null;

  return (
    <Modal open={open} onClose={handleClose} width={900} className="discovery-modal" labelledBy="discovery-title">
      <ModalHeader
        icon={Radar}
        id="discovery-title"
        title="一键检索音乐文件夹"
        subtitle="找到电脑里像音乐的文件，再由你决定把哪些文件夹或哪些歌曲加入本地曲库和转换列表。"
        onClose={handleClose}
      />

      {step === 'setup' ? (
        <div className="disc-setup">
          <div className="disc-section-title">扫描范围</div>
          <div className="disc-scope-grid">
            <button type="button" className={cx('disc-scope-card', scope === 'full' && 'is-active')} onClick={() => setScope('full')}>
              <span className="disc-scope-icon"><HardDrive size={22} /></span>
              <span className="disc-scope-copy">
                <span className="disc-scope-name">全部固定硬盘</span>
                <span className="disc-scope-desc">扫描本机固定磁盘，自动跳过 Windows、程序目录、缓存与开发依赖目录。范围最广，首次可能需要一些时间。</span>
              </span>
              <span className="disc-radio" aria-hidden="true" />
            </button>
            <button type="button" className={cx('disc-scope-card', scope === 'paths' && 'is-active')} onClick={() => setScope('paths')}>
              <span className="disc-scope-icon"><FolderSearch size={22} /></span>
              <span className="disc-scope-copy">
                <span className="disc-scope-name">只扫描指定路径</span>
                <span className="disc-scope-desc">适合已经知道音乐放在哪个文件夹。可以选择网易云音乐相关目录，或自己添加多个文件夹。</span>
              </span>
              <span className="disc-radio" aria-hidden="true" />
            </button>
          </div>

          {scope === 'paths' ? (
            <div className="disc-paths">
              <div className="disc-detect-card">
                <div className="disc-detect-head">
                  <span className="disc-detect-title"><Music2 size={15} /> 网易云音乐相关目录</span>
                  {detectedLoading ? <span className="disc-detect-loading"><Spinner size={13} /> 正在检测…</span> : null}
                </div>
                {!detectedLoading && detected && detected.installed === false ? (
                  <div className="disc-detect-empty">没有检测到本机安装的网易云音乐客户端。</div>
                ) : null}
                {!detectedLoading && detected && detected.installed && detected.paths.length === 0 ? (
                  <div className="disc-detect-empty">检测到网易云音乐，但本地曲库记录里没有可用的下载或音乐目录。</div>
                ) : null}
                {detected && detected.paths && detected.paths.map((p) => (
                  <label key={p.path} className={cx('disc-path-row', chosenPaths.has(p.path) && 'is-checked')}>
                    <CheckBox checked={chosenPaths.has(p.path)} onChange={() => togglePath(p.path)} ariaLabel={`选择 ${p.path}`} />
                    <span className="disc-path-copy">
                      <span className="disc-path-text" title={p.path}>{p.path}</span>
                      <span className="disc-path-reason">{p.reason}{p.songCount ? ` · 曲库记录 ${p.songCount} 首` : ''}</span>
                    </span>
                    {p.recommended ? <span className="disc-recommend">推荐</span> : null}
                  </label>
                ))}
                {detected && detected.paths && detected.paths.length > 0 && detectedLoading === false ? (
                  <div className="disc-detect-note"><Info size={13} /> 以上路径来自本机网易云音乐客户端的本地曲库记录，不会读取你的账号或 Cookie。</div>
                ) : null}
              </div>

              <div className="disc-custom-paths">
                <div className="disc-custom-head">
                  <span className="disc-detect-title"><FolderPlus size={15} /> 其它指定路径</span>
                  <button type="button" className="btn btn-soft btn-sm" onClick={addCustomFolders}><FolderPlus size={14} /> 添加文件夹</button>
                </div>
                {customPaths.length === 0 ? (
                  <div className="disc-detect-empty">还没有添加其它路径。可以添加多个文件夹，支持扫描子文件夹。</div>
                ) : (
                  customPaths.map((p) => (
                    <div key={p} className="disc-path-row is-checked">
                      <CheckBox checked={chosenPaths.has(p)} onChange={() => togglePath(p)} ariaLabel={`选择 ${p}`} />
                      <span className="disc-path-copy"><span className="disc-path-text" title={p}>{p}</span></span>
                      <button type="button" className="icon-btn icon-btn-sm" aria-label="移除路径" onClick={() => removeCustomPath(p)}><X size={14} /></button>
                    </div>
                  ))
                )}
              </div>
              {scanPaths.length === 0 ? <div className="disc-path-warning"><AlertTriangle size={14} /> 请至少勾选一个要扫描的文件夹。</div> : null}
            </div>
          ) : null}

          <div className="disc-filter-note">
            <ShieldCheck size={15} />
            <div>
              <b>只保留像音乐的音频</b>
              <span>时长至少 {minDurationSec} 秒；跳过提示音、铃声、音效、录音、语音、会议等名字的音频，以及没有歌名 / 歌手或「歌手 - 歌名」命名的短文件。有效的 NCM 文件会保留。</span>
            </div>
          </div>
          <div className="disc-footer">
            <span className="disc-footer-hint">扫描在本机进行，不会上传文件名或路径。</span>
            <div className="disc-footer-actions">
              <button type="button" className="btn btn-soft" onClick={onClose}>取消</button>
              <button type="button" className="btn btn-primary" onClick={startScan} disabled={scope === 'paths' && scanPaths.length === 0}>
                <Radar size={16} /> {scope === 'full' ? '开始全盘检索' : '开始检索所选路径'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {step === 'scanning' ? (
        <div className="disc-scanning">
          <div className="disc-radar"><Radar size={46} /><span className="disc-radar-ring" /></div>
          <h3>{progress && progress.phase === 'checking' ? '正在识别像音乐的音频' : '正在扫描文件夹'}</h3>
          <p>
            {progress && progress.phase === 'checking'
              ? `正在检查第 ${progress.done || 0} / ${progress.total || '…'} 个候选音频`
              : progress && progress.phase === 'walking'
                ? `已检查 ${progress.dirsScanned || 0} 个目录，找到 ${progress.candidates || 0} 个候选音频`
                : progress && progress.phase === 'starting' ? '正在准备扫描磁盘…' : '正在准备…'}
          </p>
          <div className="disc-progress-wrap">
            <ProgressBar
              value={progress && progress.phase === 'checking' && progress.total ? (progress.done || 0) / progress.total : null}
              height={6}
              tone={progress && progress.phase === 'checking' && progress.total ? 'brand' : 'indeterminate'}
            />
          </div>
          <div className="disc-current" title={progress && progress.current}>{progress && progress.current ? progress.current : ' '}</div>
          <div className="disc-scan-actions">
            <button type="button" className="btn btn-ghost-danger" disabled={cancelling} onClick={() => cancelScan(false)}>
              <X size={15} /> {cancelling ? '正在取消…' : '取消检索'}
            </button>
          </div>
        </div>
      ) : null}

      {step === 'error' ? (
        <div className="disc-error-state">
          <div className="disc-empty-icon is-error"><AlertTriangle size={28} /></div>
          <h3>检索没有完成</h3>
          <p>{error}</p>
          <div className="disc-footer-actions">
            <button type="button" className="btn btn-soft" onClick={onClose}>关闭</button>
            <button type="button" className="btn btn-primary" onClick={() => { setError(''); setStep('setup'); }}><RefreshCw size={15} /> 返回修改范围</button>
          </div>
        </div>
      ) : null}

      {step === 'results' && result ? (
        <div className="disc-results">
          <div className="disc-result-summary">
            <div className="disc-result-title">
              <span className="disc-result-icon"><CheckCircle2 size={20} /></span>
              <div>
                <b>发现 {result.folders.length} 个音乐文件夹，{result.stats.songs} 首候选歌曲</b>
                <span>扫描了 {result.stats.rootsScanned} 个磁盘 / 路径、{result.stats.dirsScanned} 个目录 · 已过滤短音频 {result.stats.skippedShort} 首、疑似非音乐 {result.stats.skippedJunk} 首</span>
              </div>
            </div>
            <div className="disc-result-stats">
              <span><Clock3 size={13} /> {(result.stats.elapsedMs / 1000).toFixed(1)} 秒</span>
              {result.stats.truncated ? <span className="disc-truncated"><AlertTriangle size={13} /> 超出范围上限，结果可能不完整</span> : null}
            </div>
          </div>
          {result.folders.length === 0 ? (
            <div className="disc-empty-state">
              <div className="disc-empty-icon"><Search size={28} /></div>
              <h3>没有找到符合筛选条件的音乐文件</h3>
              <p>可能这些文件夹里只有提示音、录音、音效或时长不足 {minDurationSec} 秒的音频。<br />可以换一个范围，或者把包含音乐的文件夹直接拖进转换页。</p>
              <button type="button" className="btn btn-primary" onClick={() => { setStep('setup'); setResult(null); }}><Radar size={15} /> 换一个范围重新检索</button>
            </div>
          ) : (
            <>
              <div className="disc-result-toolbar">
                <div className="disc-search">
                  <Search size={15} />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="筛选文件夹、歌名、歌手…" aria-label="筛选检索结果" />
                  {query ? <button type="button" onClick={() => setQuery('')} aria-label="清空筛选"><X size={14} /></button> : null}
                </div>
                <div className="disc-select-tools">
                  <CheckBox checked={allVisibleSelected} indeterminate={someVisibleSelected} onChange={toggleAllVisible} ariaLabel="全选当前结果" />
                  <span>全选{q ? '筛选结果' : '当前结果'}</span>
                  {selectedKeys.size > 0 ? <button type="button" className="btn btn-ghost btn-xs" onClick={() => setSelectedKeys(new Set())}>清空已选</button> : null}
                </div>
                <span className="disc-selected-count">已选 <b>{selectedCount}</b> 首</span>
              </div>
              <div className="disc-folder-list">
                {visibleFolders.map((f) => {
                  const isOpen = expanded.has(f.key);
                  const totalSelected = f.songs.filter((s) => selectedKeys.has(s.key)).length;
                  const folderAll = f.songs.length > 0 && totalSelected === f.songs.length;
                  const folderSome = totalSelected > 0 && !folderAll;
                  return (
                    <div key={f.key} className={cx('disc-folder', (folderAll || folderSome) && 'has-selection')}>
                      <div className="disc-folder-row">
                        <CheckBox checked={folderAll} indeterminate={folderSome} onChange={() => toggleFolder(f)} ariaLabel={`选择文件夹 ${f.path}`} />
                        <button type="button" className="disc-expand" onClick={() => toggleExpand(f.key)} aria-label={isOpen ? '收起歌曲' : '展开歌曲'}>
                          {isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                        </button>
                        <span className="disc-folder-icon"><FolderOpen size={18} /></span>
                        <button type="button" className="disc-folder-main" onClick={() => toggleExpand(f.key)} title={f.path}>
                          <span className="disc-folder-path">{f.path}</span>
                          <span className="disc-folder-meta">{f.songs.length} 首 · {formatBytes(f.songs.reduce((a, s) => a + (Number(s.size) || 0), 0))} · {fmtSummary(f.songs)}</span>
                        </button>
                        <span className="disc-folder-picked">{totalSelected ? `已选 ${totalSelected} / ${f.songs.length}` : '未选择'}</span>
                      </div>
                      {isOpen ? (
                        <div className="disc-song-list">
                          {(q && !f.path.toLowerCase().includes(q) ? f.visibleSongs : f.songs).map((s) => (
                            <label key={s.key} className={cx('disc-song-row', selectedKeys.has(s.key) && 'is-selected')}>
                              <CheckBox checked={selectedKeys.has(s.key)} onChange={() => toggleSong(s.key)} ariaLabel={`选择 ${s.title || s.fileName}`} />
                              <span className="disc-song-main">
                                <span className="disc-song-title">{s.title || s.fileName}{s.artist ? <em>{s.artist}</em> : null}</span>
                                <span className="disc-song-file" title={s.path}>{s.fileName}{s.album ? ` · ${s.album}` : ''}</span>
                              </span>
                              <span className={`disc-format tone-${formatTone(s.format)}`}>{formatFormat(s.format)}</span>
                              <span className="disc-song-duration">{formatDuration(s.durationMs)}</span>
                            </label>
                          ))}
                          {f.songs.length === 0 ? <div className="disc-detect-empty">这个文件夹没有候选歌曲。</div> : null}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
                {visibleFolders.length === 0 ? <div className="disc-no-match">没有符合 “{query}” 的文件夹或歌曲。</div> : null}
              </div>
              <div className="disc-footer">
                <div className="disc-footer-note">
                  加入后：非 NCM 进入本地曲库，用于已有识别、分类整理与查重；NCM 同时追加到转换列表。
                </div>
                <div className="disc-footer-actions">
                  <button type="button" className="btn btn-soft" onClick={() => { setStep('setup'); }}>返回修改范围</button>
                  <button type="button" className="btn btn-primary" disabled={selectedCount === 0 || adding} onClick={handleConfirm}>
                    {adding ? <Spinner size={15} /> : <CheckCircle2 size={16} />}
                    加入所选的 {selectedCount} 首
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      ) : null}
    </Modal>
  );
}
