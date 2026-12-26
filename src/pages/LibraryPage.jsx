import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  LibraryBig, RefreshCw, FolderPlus, Search, X, Play, Pause, FolderOpen, Trash2,
  CheckCircle2, AlertCircle, AlertTriangle, Info, ArrowRight, PencilLine, Copy,
  FolderTree, User, Disc3, Layers, Clock3, HardDrive, Music2, ChevronRight,
  ShieldCheck, ListRestart, Plus, Filter, CircleCheck, FolderInput, ScanSearch,
  ArrowDownAZ, FileMusic, RotateCcw, GripVertical, ListFilter, Hash, Check, Sparkles,
} from 'lucide-react';
import { CheckBox, Switch, Segmented, Select, Spinner, ProgressBar, Badge } from '../components/controls';
import { ConfirmDialog, Modal, ModalHeader } from '../components/Modal';
import MetadataFillModal from '../components/MetadataFillModal';
import AiCompletionModal from '../components/AiCompletionModal';
import LyricsManager from '../components/LyricsManager';
import {
  cx, formatBytes, formatDuration, formatFormat, formatTone, formatElapsed,
} from '../lib/format';

const ORG_MODES = [
  { value: 'artist', title: '按歌手', example: '歌手 / 歌曲.flac', desc: '每位歌手的歌集中在一个以歌手命名的文件夹里。', icon: User },
  { value: 'album', title: '按专辑', example: '专辑 / 歌曲.flac', desc: '同一张专辑的歌集中在一个以专辑命名的文件夹里。', icon: Disc3 },
  { value: 'artist-album', title: '按歌手 → 专辑', example: '歌手 / 专辑 / 歌曲.flac', desc: '先按歌手分一层，再按专辑分一层，最整齐。', icon: Layers },
];
const RENAME_PRESETS = [
  { id: 'title-artist', label: '歌名-歌手', template: '{title}-{artist}', example: '迷星叫-MyGO!!!!!' },
  { id: 'artist-title', label: '歌手-歌名', template: '{artist}-{title}', example: 'MyGO!!!!!-迷星叫' },
  { id: 'title', label: '仅歌名', template: '{title}', example: '迷星叫' },
  { id: 'custom', label: '自定义', template: null, example: '{title} ({artist})' },
];

function safeSeg(name, fallback) {
  const s = String(name || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').replace(/[. ]+$/g, '').trim();
  return s.slice(0, 100) || fallback;
}
function examplePath(track, mode, target, fileName = track.fileName) {
  if (!track) return '';
  const parts = [];
  if (mode === 'artist') parts.push(safeSeg(track.artist, '未知歌手'));
  if (mode === 'album') parts.push(safeSeg(track.album, '未知专辑'));
  if (mode === 'artist-album') parts.push(safeSeg(track.artist, '未知歌手'), safeSeg(track.album, '未知专辑'));
  return `${target || '目标目录'}\\${parts.join('\\')}\\${fileName}`;
}
function explicitArtistParts(raw) {
  const out = [];
  for (const part of String(raw || '').split(/\s*(?:\/|,|，|、|;|；|\|)\s*|\s+(?:feat\.?|ft\.?|featuring)\s+/i)) {
    const s = part.trim();
    if (s && !out.some((x) => x.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  return out;
}
function isAmbiguousArtistClient(part) {
  return /[&＆+＋×]|\bwith\b/i.test(String(part || ''));
}
function splitAmbiguousClient(part) {
  return String(part || '').split(/\s*[&＆+＋×]\s*|\s+with\s+/i).map((x) => x.trim()).filter(Boolean);
}
function resolvedArtistNames(raw, decisions) {
  const out = [];
  const add = (s) => { const t = String(s || '').trim(); if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t); };
  for (const part of explicitArtistParts(raw)) {
    if (!isAmbiguousArtistClient(part)) { add(part); continue; }
    const d = decisions && decisions[part.normalize('NFKC').trim().toLowerCase()];
    if (d && d.split) { const names = Array.isArray(d.names) && d.names.length >= 2 ? d.names : splitAmbiguousClient(part); for (const n of names) add(n); }
    else add(part);
  }
  return out.length ? out : ['未知歌手'];
}
function orgExamplePath(track, mode, target, decisions) {
  if (!track) return '';
  const names = resolvedArtistNames(track.artist, decisions).map((n) => safeSeg(n, '未知歌手'));
  const album = safeSeg(track.album, '未知专辑');
  if (mode === 'album') return `${target || '目标目录'}\\${album}\\${track.fileName}`;
  if (mode === 'artist') return `${target || '目标目录'}\\${names[0]}\\${track.fileName}`;
  return `${target || '目标目录'}\\${names[0]}\\${album}\\${track.fileName}`;
}
function qualityLine(t) {
  const parts = [];
  if (t.format === 'ncm') parts.push('NCM' + (t.innerFormat ? `（内含 ${String(t.innerFormat).toUpperCase()}）` : ''));
  else parts.push(formatFormat(t.format));
  if (t.bitsPerSample) parts.push(`${t.bitsPerSample}-bit`);
  if (t.sampleRate) parts.push(`${t.sampleRate % 1000 === 0 ? t.sampleRate / 1000 : (t.sampleRate / 1000).toFixed(1)} kHz`);
  if (t.bitrate) parts.push(`${Math.round(t.bitrate / 1000)} kbps`);
  return parts.join(' · ');
}
function durationClock(ms) {
  return formatDuration(ms);
}
function formatOptionsOf(tracks) {
  const set = new Set(tracks.map((t) => String(t.format || '').toLowerCase()).filter(Boolean));
  const order = ['ncm', 'flac', 'mp3', 'wav', 'ape', 'aiff', 'm4a', 'aac', 'ogg', 'opus', 'wma'];
  const formats = Array.from(set).sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
  return [{ value: 'all', label: '全部格式' }, ...formats.map((f) => ({ value: f, label: formatFormat(f) }))];
}

function LibEmpty({ hasSources, onAddRoot, onNavigate, onDiscover }) {
  return (
    <div className="lib-empty glass">
      <div className="lib-empty-art"><LibraryBig size={34} /></div>
      <h3>本地曲库还是空的</h3>
      <p>
        在「转换」页添加音乐文件夹或使用一键检索后，歌曲会自动进入本地曲库。<br />
        曲库可用来识别网易云歌单里“电脑里已有”的歌曲，也可以在这里分类整理、批量改名和查找重复歌曲。
      </p>
      <div className="lib-empty-actions">
        <button type="button" className="btn btn-primary" onClick={onAddRoot}><FolderPlus size={16} /> 添加曲库文件夹</button>
        <button type="button" className="btn btn-soft" onClick={onDiscover}><ScanSearch size={16} /> 去转换页一键检索</button>
        <button type="button" className="btn btn-soft" onClick={() => onNavigate('convert')}><ArrowRight size={16} /> 去转换页</button>
      </div>
      {!hasSources ? <div className="lib-empty-note"><Info size={14} /> 你还没有添加任何曲库来源；添加后会自动扫描其中的音乐文件（自动跳过短音频、提示音与录音）。</div> : null}
    </div>
  );
}

function LibScanStrip({ library, progress }) {
  if (!library || library.status !== 'scanning') return null;
  const p = progress && progress.kind === 'scan' ? progress : (library.progress || {});
  const pct = p.total ? Math.round(((p.done || 0) / p.total) * 100) : null;
  return (
    <div className="lib-scan-strip">
      <Spinner size={16} />
      <div className="lib-scan-main">
        <div className="lib-scan-line">
          <span>{p.phase === 'collecting' ? '正在收集曲库里的音频文件…' : '正在读取歌曲信息…'}</span>
          <span>{p.total ? `${p.done || 0} / ${p.total}` : ''}{pct !== null ? ` · ${pct}%` : ''}</span>
        </div>
        <ProgressBar value={pct !== null ? pct / 100 : 0.12} height={4} />
        {p.current ? <div className="lib-scan-current" title={p.current}>{p.current}</div> : null}
      </div>
    </div>
  );
}

function LibraryRow({ track, selected, onToggle, onOpen, onPlay, isCurrent, isPlaying }) {
  const playable = ['flac', 'mp3', 'm4a', 'aac', 'wav', 'ogg', 'opus'].includes(String(track.format).toLowerCase());
  return (
    <div className={cx('lib-row', selected && 'is-selected')} role="row" onClick={() => onToggle(track.key)}>
      <div className="lib-col-check"><CheckBox checked={selected} onChange={() => onToggle(track.key)} ariaLabel={`选择 ${track.title}`} /></div>
      <div className="lib-col-main">
        <span className={`lib-format-tile tone-${formatTone(track.format)}`}>{formatFormat(track.format)}</span>
        <span className="lib-track-copy">
          <span className="lib-track-title" title={track.title}>{track.title || track.fileName}</span>
          <span className="lib-track-artist" title={track.artist}>{track.artist || '未知歌手'}</span>
        </span>
      </div>
      <span className="lib-col-album" title={track.album}>{track.album || '—'}</span>
      <span className="lib-col-quality" title={qualityLine(track)}>{qualityLine(track)}</span>
      <span className="lib-col-time">{durationClock(track.durationMs)}</span>
      <span className="lib-col-size">{formatBytes(track.size)}</span>
      <span className="lib-col-actions">
        {playable ? (
          <button type="button" className={cx('lib-play', isCurrent && isPlaying && 'is-playing')} title={isCurrent && isPlaying ? '暂停试听' : '播放试听'} aria-label="播放试听"
            onClick={(e) => { e.stopPropagation(); onPlay(track); }}>
            {isCurrent && isPlaying ? <Pause size={13} fill="currentColor" /> : <Play size={13} fill="currentColor" />}
          </button>
        ) : null}
        <button type="button" className="icon-btn icon-btn-sm" title="在文件管理器中显示" aria-label="在文件管理器中显示"
          onClick={(e) => { e.stopPropagation(); onOpen(track.path); }}><FolderOpen size={15} /></button>
      </span>
    </div>
  );
}

export default function LibraryPage({
  library, libraryProgress, settings, updateSettings, appInfo, player, toast,
  onOpenOutput, onNavigate, onRefreshSources, busy,
}) {
  const [tab, setTab] = useState('overview');
  const [query, setQuery] = useState('');
  const [formatFilter, setFormatFilter] = useState('all');
  const [selectedKeys, setSelectedKeys] = useState(() => new Set());
  const [visibleLimit, setVisibleLimit] = useState(200);
  const [addBusy, setAddBusy] = useState(false);
  const [clearConfirm, setClearConfirm] = useState(false);
  const [clearBusy, setClearBusy] = useState(false);
  const [metaFillTargets, setMetaFillTargets] = useState(null);

  // Organise state
  const [orgMode, setOrgMode] = useState('artist-album');
  const [orgAction, setOrgAction] = useState('copy');
  const [orgTarget, setOrgTarget] = useState('');
  const [orgScope, setOrgScope] = useState('all');
  const [orgAddTarget, setOrgAddTarget] = useState(false);
  const [orgBusy, setOrgBusy] = useState(false);
  const [orgConfirm, setOrgConfirm] = useState(false);
  const [orgReport, setOrgReport] = useState(null);
  const [orgError, setOrgError] = useState('');
  const [artistPending, setArtistPending] = useState(null);
  const [artistDraft, setArtistDraft] = useState({});
  const [orgAnalyzing, setOrgAnalyzing] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiConfirm, setAiConfirm] = useState(false);
  const [aiResult, setAiResult] = useState(null);
  const [aiProgress, setAiProgress] = useState(null);
  const [undoInfo, setUndoInfo] = useState({ count: 0, items: [] });
  const [undoConfirm, setUndoConfirm] = useState(false);
  const [undoBusy, setUndoBusy] = useState(false);

  // Rename state
  const [renamePreset, setRenamePreset] = useState('title-artist');
  const [renameTemplate, setRenameTemplate] = useState('{title}-{artist}');
  const [renameScope, setRenameScope] = useState('all');
  const [renamePreview, setRenamePreview] = useState(null);
  const [renamePreviewLoading, setRenamePreviewLoading] = useState(false);
  const [renameError, setRenameError] = useState('');
  const [renameConfirm, setRenameConfirm] = useState(false);
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameReport, setRenameReport] = useState(null);

  // Duplicates state
  const [dupBusy, setDupBusy] = useState(false);
  const [dupResult, setDupResult] = useState(null);
  const [dupError, setDupError] = useState('');
  const [keepMap, setKeepMap] = useState({});
  const [dupTrashBusy, setDupTrashBusy] = useState(false);
  const [dupConfirm, setDupConfirm] = useState(false);
  const [dupArtistConfirmed, setDupArtistConfirmed] = useState({});
  const [copyPlan, setCopyPlan] = useState(null);
  const [copyPlanBusy, setCopyPlanBusy] = useState(false);
  const [copyCleanupBusy, setCopyCleanupBusy] = useState(false);
  const [copyCleanupConfirm, setCopyCleanupConfirm] = useState(false);

  const allLibraryTracks = library?.tracks || [];
  const artistCopySet = useMemo(() => new Set((library?.artistCopies || []).map((p) => String(p).toLowerCase())), [library?.artistCopies]);
  // Classification copies stay on disk for their artist folders, but they are
  // not songs: hide them from counts, selection, organise, rename and dedupe.
  const tracks = useMemo(() => allLibraryTracks.filter((t) => !artistCopySet.has(String(t.path || '').toLowerCase())), [allLibraryTracks, artistCopySet]);
  const hiddenArtistCopyTracks = allLibraryTracks.filter((t) => artistCopySet.has(String(t.path || '').toLowerCase())).length;
  const roots = library?.roots || [];
  const manualFiles = library?.files || [];
  const libraryBusy = busy || library?.status === 'scanning';
  const scannedAt = library?.scannedAt || 0;
  const selectedValidCount = useMemo(() => tracks.reduce((n, t) => n + (selectedKeys.has(t.key) ? 1 : 0), 0), [tracks, selectedKeys]);
  const selectedKeyList = useMemo(() => tracks.filter((t) => selectedKeys.has(t.key)).map((t) => t.key), [tracks, selectedKeys]);
  const selectedKeySignature = selectedKeyList.join(',');

  useEffect(() => {
    if (!orgTarget && appInfo?.defaultOrganizeDir) setOrgTarget(appInfo.defaultOrganizeDir);
  }, [appInfo, orgTarget]);

  useEffect(() => {
    // prune selections that no longer exist after a rescan / move / rename
    setSelectedKeys((prev) => {
      if (!prev.size) return prev;
      const alive = new Set(tracks.map((t) => t.key));
      let changed = false;
      const next = new Set();
      for (const k of prev) { if (alive.has(k)) next.add(k); else changed = true; }
      return changed ? next : prev;
    });
  }, [scannedAt]);

  useEffect(() => {
    if (orgScope === 'selected' && selectedValidCount === 0) setOrgScope('all');
    if (renameScope === 'selected' && selectedValidCount === 0) setRenameScope('all');
  }, [orgScope, renameScope, selectedValidCount]);

  useEffect(() => { setVisibleLimit(200); }, [query, formatFilter]);
  useEffect(() => {
    if (!window.omni.ai || typeof window.omni.ai.onProgress !== 'function') return undefined;
    return window.omni.ai.onProgress((p) => setAiProgress(p));
  }, []);
  useEffect(() => {
    if (!window.omni.undo) return undefined;
    let alive = true;
    const load = () => { window.omni.undo.status().then((s) => { if (alive) setUndoInfo(s); }).catch(() => {}); };
    load();
    let off = () => {};
    try { off = window.omni.undo.onChanged((s) => { if (alive) setUndoInfo(s); }); } catch { /* ignore */ }
    return () => { alive = false; try { if (typeof off === 'function') off(); } catch { /* ignore */ } };
  }, []);

  const formatOptions = useMemo(() => formatOptionsOf(tracks), [tracks]);
  const filteredTracks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tracks.filter((t) => {
      if (formatFilter !== 'all' && String(t.format).toLowerCase() !== formatFilter) return false;
      if (!q) return true;
      return `${t.title || ''} ${t.artist || ''} ${t.album || ''} ${t.fileName || ''} ${t.path || ''}`.toLowerCase().includes(q);
    });
  }, [tracks, query, formatFilter]);
  const visibleTracks = filteredTracks.slice(0, visibleLimit);
  // Selection is deliberately based on ALL filtered tracks, not just the
  // rendered window (200 rows initially). "全选" must never silently stop at
  // the first 200 / 300 displayed rows.
  const filteredSelectedCount = filteredTracks.reduce((n, t) => n + (selectedKeys.has(t.key) ? 1 : 0), 0);
  const allVisibleSelected = filteredTracks.length > 0 && filteredSelectedCount === filteredTracks.length;
  const someVisibleSelected = filteredSelectedCount > 0 && !allVisibleSelected;
  const scanningProgress = libraryProgress && libraryProgress.kind === 'scan' ? libraryProgress : (library?.progress || null);

  function toggleTrack(key) {
    setSelectedKeys((prev) => { const n = new Set(prev); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  }
  function toggleAllVisible(checked) {
    setSelectedKeys((prev) => {
      const n = new Set(prev);
      for (const t of filteredTracks) { if (checked) n.add(t.key); else n.delete(t.key); }
      return n;
    });
  }

  function handlePlay(track) {
    if (!player) return;
    player.onPlay({ path: track.path, title: track.title, artist: track.artist, cover: '', durationMs: track.durationMs });
  }

  async function addRoot() {
    if (libraryBusy) return;
    setAddBusy(true);
    try {
      const dir = await window.omni.dialog.pickDirectory();
      if (dir) {
        await window.omni.library.addSources({ roots: [dir], label: '手动添加' });
        toast('已添加曲库文件夹，正在更新本地曲库…', 'success');
      }
    } catch (err) { toast(err.message || '添加曲库文件夹失败', 'error'); }
    finally { setAddBusy(false); }
  }

  async function handleRescan() {
    try {
      setQuery('');
      const snap = await window.omni.library.rescan();
      toast('本地曲库已刷新', 'success');
      const copySet = new Set(((snap && snap.artistCopies) || []).map((p) => String(p).toLowerCase()));
      const missingAll = ((snap && snap.tracks) || []).filter((t) => !copySet.has(String(t.path || '').toLowerCase())
        && t.format !== 'ncm' && Array.isArray(t.missingFields) && t.missingFields.length > 0);
      const missing = missingAll.filter((t) => ['flac', 'mp3'].includes(String(t.format || '').toLowerCase()));
      const unsupported = missingAll.length - missing.length;
      if (unsupported > 0) {
        toast(`另有 ${unsupported} 首歌曲暂不支持直接写入标签（如 M4A，或实际是 M4A 的伪装扩展名）；它们仍可正常改名和分类。`, 'info');
      }
      if (missing.length) {
        setMetaFillTargets(missing.map((t) => ({
          id: t.key, kind: 'audio', path: t.path, fileName: t.fileName,
          title: t.title, artist: t.artist, album: t.album, durationMs: t.durationMs,
          missingFields: t.missingFields || [],
        })));
      }
    } catch (err) { toast(err.message || '刷新曲库失败', 'error'); }
  }

  async function requestAiComplete() {
    if (aiBusy || busy || library?.status === 'scanning' || tracks.length === 0) return;
    if (selectedValidCount === 0) {
      toast('请先在「曲库总览」勾选要补全的歌曲；AI 补全不再默认处理整个曲库。', 'info');
      return;
    }
    try {
      const cfg = await window.omni.ai.getConfig();
      if (!cfg || !cfg.configured) {
        toast('请先在「设置 → AI 歌曲信息补全」填入你自己的 API 地址、模型和 API Key；费用由该 API 账户承担。', 'info');
        onNavigate && onNavigate('settings');
        return;
      }
      setAiConfirm(true);
    } catch (err) { toast(err.message || '读取 AI 配置失败', 'error'); }
  }

  async function runAiComplete() {
    setAiConfirm(false); setAiBusy(true); setAiProgress({ phase: 'prepare', done: 0, total: selectedValidCount });
    const chosen = tracks.filter((t) => selectedKeys.has(t.key));
    try {
      const res = await window.omni.ai.completeLibrary(chosen.map((t) => t.key));
      setAiResult(res);
      if (!(res.applied || []).length && !(res.pending || []).length) {
        if ((res.errors || []).length) toast(`AI 补全失败：${res.errors.length} 首请求/写入失败${res.skippedNoInfo ? `，${res.skippedNoInfo} 首 AI 未能确定` : ''}。${res.errors[0]?.error || ''}`, 'error');
        else if (res.skippedNoInfo > 0) toast(`AI 未能确定 ${res.skippedNoInfo} 首的发行日期等缺失信息，文件保持原样；这不是信息已完整。`, 'info');
        else if (res.skippedUnsupported > 0) toast(`所选 ${res.skippedUnsupported} 首暂不支持写入标签（目前支持 FLAC / MP3）。`, 'info');
        else toast(`所选 ${res.skippedComplete || 0} 首信息已齐，无需补全。`, 'info');
      } else {
        toast(`AI 补全完成：自动写入 ${res.applied?.length || 0} 首${res.pending?.length ? `，${res.pending.length} 首等你确认` : ''}`, res.pending?.length ? 'info' : 'success');
      }
    } catch (err) {
      toast(err.message || 'AI 补全失败', 'error');
    } finally { setAiBusy(false); setAiProgress(null); }
  }
  async function cancelAiComplete() {
    try { await window.omni.ai.cancelComplete(); toast('正在取消 AI 补全…', 'info'); }
    catch (err) { toast(err.message || '取消失败', 'error'); }
  }
  async function doUndoNow() {
    if (undoBusy || !undoInfo.count) return;
    setUndoConfirm(false); setUndoBusy(true);
    try {
      const r = await window.omni.undo.perform();
      toast(r.ok ? `已撤销：${r.label}${r.trashed ? `（移入回收站 ${r.trashed} 个）` : ''}` : `已撤销「${r.label}」，但有 ${r.errors.length} 项未能恢复：${r.errors[0]}`, r.ok ? 'success' : 'error');
      setDupResult(null); setCopyPlan(null); setOrgReport(null); setRenameReport(null);
    } catch (err) { toast(err.message || '撤销失败', 'error'); }
    finally { setUndoBusy(false); }
  }

  async function removeRoot(id) {
    try { await window.omni.library.removeRoot(id); toast('已移除来源，正在重新扫描曲库…', 'info'); }
    catch (err) { toast(err.message || '移除来源失败', 'error'); }
  }

  async function doClearSources() {
    setClearBusy(true);
    try {
      await window.omni.library.clearSources();
      setClearConfirm(false);
      setSelectedKeys(new Set());
      setDupResult(null); setRenamePreview(null); setOrgReport(null);
      toast('已清空曲库来源（不会删除磁盘上的文件）', 'success');
    } catch (err) { toast(err.message || '清空来源失败', 'error'); }
    finally { setClearBusy(false); }
  }

  // ------------------------------------------------------------------ organise
  const orgTracks = useMemo(() => {
    if (orgScope === 'selected') return tracks.filter((t) => selectedKeys.has(t.key));
    return tracks;
  }, [tracks, orgScope, selectedKeys]);
  const orgFolderCount = useMemo(() => {
    const set = new Set();
    for (const t of orgTracks) {
      const names = resolvedArtistNames(t.artist, library && library.artistDecisions).map((n) => safeSeg(n, '未知歌手'));
      if (orgMode === 'artist') for (const n of names) set.add(n);
      else if (orgMode === 'album') set.add(safeSeg(t.album, '未知专辑'));
      else for (const n of names) set.add(`${n}\\${safeSeg(t.album, '未知专辑')}`);
    }
    return set.size;
  }, [orgTracks, orgMode, library && library.artistDecisions]);
  const orgModeInfo = ORG_MODES.find((m) => m.value === orgMode) || ORG_MODES[0];
  const orgTaskProgress = libraryProgress && libraryProgress.kind === 'task' && libraryProgress.task === 'organize' ? libraryProgress : null;

  async function prepareOrganize() {
    if (!orgTarget || !orgTracks.length || orgBusy || orgAnalyzing) return;
    if (orgMode === 'album') { setOrgConfirm(true); return; }
    setOrgAnalyzing(true);
    try {
      const artists = Array.from(new Set(orgTracks.map((t) => String(t.artist || '').trim()).filter(Boolean)));
      const res = await window.omni.library.analyzeArtists(artists);
      if (res.pending && res.pending.length) {
        const draft = {};
        for (const p of res.pending) draft[p.token] = p.suggestion === 'split' || p.suggestion === 'group' ? p.suggestion : '';
        setArtistDraft(draft);
        setArtistPending(res.pending);
      } else {
        setOrgConfirm(true);
      }
    } catch (err) {
      toast(err.message || '检查歌手组合失败', 'error');
    } finally { setOrgAnalyzing(false); }
  }

  async function confirmArtistDecisions() {
    if (!artistPending) return;
    if (artistPending.some((p) => !artistDraft[p.token])) {
      toast('请为每个待确认的歌手组合选择「组合不拆」或「拆分多位歌手」', 'info');
      return;
    }
    try {
      const decisions = artistPending.map((p) => ({ token: p.token, split: artistDraft[p.token] === 'split' }));
      await window.omni.library.setArtistDecisions(decisions);
      setArtistPending(null); setArtistDraft({});
      setOrgConfirm(true);
    } catch (err) { toast(err.message || '保存歌手拆分方式失败', 'error'); }
  }
  function cancelArtistDecisions() {
    setArtistPending(null); setArtistDraft({});
  }

  async function startOrganize() {
    if (!orgTarget || !orgTracks.length) return;
    setOrgConfirm(false); setOrgBusy(true); setOrgError(''); setOrgReport(null);
    try {
      const report = await window.omni.library.organize({
        mode: orgMode, action: orgAction, targetDir: orgTarget,
        keys: orgScope === 'selected' ? [...selectedKeys] : null,
        addTargetToLibrary: orgAddTarget,
      });
      setOrgReport(report);
      toast(`整理完成：${orgAction === 'copy' ? '复制' : '移动'} ${report.succeeded} 首${report.failed ? `，失败 ${report.failed} 首` : ''}${report.skipped ? `，跳过 ${report.skipped} 首` : ''}`, report.failed ? 'error' : 'success');
      if (orgAction === 'move' && report.succeeded > 0 && onRefreshSources) onRefreshSources();
    } catch (err) {
      setOrgError(err.message || '整理失败');
      toast(err.message || '整理失败', 'error');
    } finally { setOrgBusy(false); }
  }

  async function pickOrgTarget() {
    if (orgBusy) return;
    try { const dir = await window.omni.dialog.pickDirectory(); if (dir) setOrgTarget(dir); }
    catch (err) { toast(err.message || '选择目标目录失败', 'error'); }
  }
  function changeOrgAction(a) { setOrgAction(a); setOrgAddTarget(a === 'move'); }

  async function openDir(dir) {
    try { await window.omni.shell.openPath(dir); } catch (err) { toast(err.message || '无法打开目录', 'error'); }
  }

  // ------------------------------------------------------------------ rename
  const renameTracks = useMemo(() => (renameScope === 'selected' ? tracks.filter((t) => selectedKeys.has(t.key)) : tracks), [tracks, renameScope, selectedKeys]);
  const renameTaskProgress = libraryProgress && libraryProgress.kind === 'task' && libraryProgress.task === 'rename' ? libraryProgress : null;

  useEffect(() => {
    if (tab !== 'rename') return undefined;
    let alive = true;
    setRenamePreviewLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await window.omni.library.renamePreview({
          template: renameTemplate,
          keys: renameScope === 'selected' ? [...selectedKeys] : null,
        });
        if (alive) { setRenamePreview(res); setRenameError(''); }
      } catch (err) {
        if (alive) { setRenamePreview(null); setRenameError(err.message || '预览失败'); }
      } finally { if (alive) setRenamePreviewLoading(false); }
    }, 220);
    return () => { alive = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, renameTemplate, renameScope, scannedAt, selectedKeySignature, tracks.length]);

  function choosePreset(preset) {
    setRenamePreset(preset.id);
    if (preset.template !== null) setRenameTemplate(preset.template);
    setRenameReport(null);
  }
  async function doRename() {
    setRenameConfirm(false); setRenameBusy(true); setRenameError(''); setRenameReport(null);
    try {
      const report = await window.omni.library.renameApply({ template: renameTemplate, keys: renameScope === 'selected' ? [...selectedKeys] : null });
      setRenameReport(report);
      toast(`改名完成：处理 ${report.renamed} 个文件${report.failed ? `，失败 ${report.failed} 个` : ''}`, report.failed ? 'error' : 'success');
      if (report.renamed > 0 && onRefreshSources) onRefreshSources();
    } catch (err) {
      setRenameError(err.message || '批量改名失败');
      toast(err.message || '批量改名失败', 'error');
    } finally { setRenameBusy(false); }
  }

  // ------------------------------------------------------------------ duplicates
  const dupTaskProgress = libraryProgress && libraryProgress.kind === 'task' && libraryProgress.task === 'duplicates' ? libraryProgress : null;
  const dupToRemove = useMemo(() => {
    if (!dupResult) return [];
    const map = new Map();
    for (const g of dupResult.groups) {
      if (g.needsArtistConfirm && !dupArtistConfirmed[g.id]) continue;
      const keep = keepMap[g.id] || g.suggestedKeepKey;
      for (const t of g.tracks) if (t.key !== keep) map.set(t.key, t);
    }
    return Array.from(map.values());
  }, [dupResult, keepMap, dupArtistConfirmed]);
  const dupKeptCount = useMemo(() => {
    if (!dupResult) return 0;
    let n = 0;
    for (const g of dupResult.groups) {
      if (g.needsArtistConfirm && !dupArtistConfirmed[g.id]) n += g.tracks.length;
      else if (g.tracks.some((t) => t.key === (keepMap[g.id] || g.suggestedKeepKey))) n += 1;
    }
    return n;
  }, [dupResult, keepMap, dupArtistConfirmed]);

  async function runDuplicateScan() {
    if (dupBusy) return;
    setDupBusy(true); setDupError(''); setDupTrashBusy(false);
    try {
      const r = await window.omni.library.findDuplicates();
      setDupResult(r);
      setDupArtistConfirmed({});
      const map = {};
      for (const g of r.groups || []) map[g.id] = g.suggestedKeepKey || (g.tracks[0] && g.tracks[0].key);
      setKeepMap(map);
      toast((r.groups || []).length ? `发现 ${r.groups.length} 组重复歌曲；共 ${r.removableCount} 个建议清理副本` : '没有发现重复歌曲', (r.groups || []).length ? 'info' : 'success');
    } catch (err) {
      setDupError(err.message || '查重失败'); toast(err.message || '查重失败', 'error');
    } finally { setDupBusy(false); }
  }

  function chooseKeep(groupId, key) { setKeepMap((prev) => ({ ...prev, [groupId]: key })); }
  function resetSuggestion(group) { chooseKeep(group.id, group.suggestedKeepKey || group.tracks[0].key); }
  function sameHashCounts(group) {
    const count = new Map();
    for (const t of group.tracks) if (t.sha256) count.set(t.sha256, (count.get(t.sha256) || 0) + 1);
    return count;
  }
  async function detectArtistCopyCleanup() {
    if (copyPlanBusy || copyCleanupBusy) return;
    setCopyPlanBusy(true);
    try {
      const plan = await window.omni.library.planArtistCopyCleanup();
      setCopyPlan(plan);
      toast(plan.totalRedundant ? `检测到 ${plan.affectedSongs} 首歌共有 ${plan.totalRedundant} 个多余分类副本` : '没有发现多余的分类副本', plan.totalRedundant ? 'info' : 'success');
    } catch (err) { toast(err.message || '检测分类副本失败', 'error'); }
    finally { setCopyPlanBusy(false); }
  }
  async function cleanupArtistCopiesNow() {
    setCopyCleanupConfirm(false); setCopyCleanupBusy(true);
    try {
      const r = await window.omni.library.cleanupRedundantArtistCopies();
      toast(`已把 ${r.trashedCount} 个多余分类副本移入回收站，保留 ${r.totalKept || 0} 个（每首歌 1 个主文件 + 每位歌手目录 1 份）${r.failedCount ? `，失败 ${r.failedCount} 个` : ''}`, r.failedCount ? 'error' : 'success');
      setCopyPlan(null);
      await runDuplicateScan();
    } catch (err) { toast(err.message || '清理分类副本失败', 'error'); }
    finally { setCopyCleanupBusy(false); }
  }
  async function doTrashDuplicates() {
    setDupConfirm(false); setDupTrashBusy(true); setDupError('');
    try {
      const paths = dupToRemove.map((t) => t.path);
      const result = await window.omni.library.trashFiles(paths);
      if (result.failed && result.failed.length) {
        setDupError(`有 ${result.failed.length} 个文件没能移入回收站：${result.failed.slice(0, 2).map((x) => x.error).join('；')}`);
      }
      toast(result.failed.length ? `已移入回收站 ${result.trashed.length} 个，失败 ${result.failed.length} 个` : `已把 ${result.trashed.length} 个多余副本移入回收站（可恢复）`, result.failed.length ? 'error' : 'success');
      setDupResult(null); setKeepMap({});
      setDupArtistConfirmed({});
      await runDuplicateScan();
      if (result.trashed.length > 0 && onRefreshSources) onRefreshSources();
    } catch (err) {
      setDupError(err.message || '清理失败'); toast(err.message || '清理失败', 'error');
    } finally { setDupTrashBusy(false); }
  }

  if (!library) {
    return (
      <div className="page library-page">
        <header className="page-head">
          <div className="page-head-copy"><div className="eyebrow">本地曲库</div><h1>歌曲管理</h1><p>正在读取本地曲库…</p></div>
        </header>
        <div className="lib-loading glass"><Spinner size={22} /> 正在读取本地曲库…</div>
      </div>
    );
  }

  const hasSources = roots.length > 0 || manualFiles.length > 0;
  const tabDefs = [
    { id: 'overview', label: '曲库总览', icon: LibraryBig },
    { id: 'lyrics', label: '歌词管理', icon: FileMusic },
    { id: 'organize', label: '分类整理', icon: FolderTree },
    { id: 'rename', label: '批量改名', icon: PencilLine },
    { id: 'duplicates', label: '重复歌曲', icon: Copy },
  ];
  const totalSize = tracks.reduce((n, t) => n + (Number(t.size) || 0), 0);
  const artistCount = new Set(tracks.map((t) => (t.artist || '未知歌手').toLowerCase())).size;

  return (
    <div className="page library-page">
      <header className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">本地曲库</div>
          <h1>歌曲管理</h1>
          <p>整理分类、批量改名、查找重复歌曲。曲库来自转换栏来源与一键检索确认的文件夹，只在本机处理。</p>
        </div>
        <div className="page-head-actions">
          <button type="button" className="btn btn-soft btn-sm" onClick={addRoot} disabled={libraryBusy || addBusy}>
            {addBusy ? <Spinner size={14} /> : <FolderPlus size={15} />} 添加曲库文件夹
          </button>
          <button type="button" className="btn btn-soft btn-sm" onClick={handleRescan} disabled={library?.status === 'scanning'}>
            <RefreshCw size={15} className={library?.status === 'scanning' ? 'spin' : ''} /> {library?.status === 'scanning' ? '正在刷新…' : '刷新曲库'}
          </button>
          <button type="button" className="btn btn-soft btn-sm" onClick={() => setUndoConfirm(true)} disabled={!undoInfo.count || undoBusy || libraryBusy} title={undoInfo.items?.[0]?.label || '没有可撤销的操作'}>
            {undoBusy ? <Spinner size={14} /> : <RotateCcw size={15} />} 撤销上一步{undoInfo.count ? `（${undoInfo.count}）` : ''}
          </button>
          <button type="button" className="btn btn-soft btn-sm" onClick={requestAiComplete} disabled={libraryBusy || aiBusy || tracks.length === 0} title="使用你在设置中配置的 AI API 补全副标题、发行日期、流派、语言">
            {aiBusy ? <Spinner size={14} /> : <Sparkles size={15} />} {aiBusy ? 'AI 补全中…' : 'AI 补全信息'}
          </button>
        </div>
      </header>

      <div className="lib-tabs glass">
        <div className="lib-tab-list" role="tablist" aria-label="歌曲管理功能">
          {tabDefs.map((t) => {
            const Icon = t.icon;
            return (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={cx('lib-tab', tab === t.id && 'is-active')} onClick={() => setTab(t.id)}>
                <Icon size={16} /> {t.label}
                {t.id === 'organize' && selectedValidCount > 0 ? <span className="lib-tab-count">已选 {selectedValidCount}</span> : null}
              </button>
            );
          })}
        </div>
        <div className="lib-tabs-stats">
          <span><b>{tracks.length}</b> 首歌曲</span>
          <span><b>{artistCount}</b> 位歌手</span>
          <span><b>{library.lyrics?.length || 0}</b> 个歌词</span>
          {hiddenArtistCopyTracks > 0 ? <span title="多歌手目录中各保留的副本，不计入歌曲数量"><b>{hiddenArtistCopyTracks}</b> 个分类副本（已隐藏）</span> : null}
          <span><b>{formatBytes(totalSize)}</b></span>
        </div>
      </div>

      <LibScanStrip library={library} progress={libraryProgress} />
      {aiBusy ? (
        <div className="glass ai-progress-panel">
          <div className="ai-progress-main">
            <Spinner size={16} />
            <span>
              {(!aiProgress || aiProgress.phase === 'prepare') ? '正在准备 AI 补全…' : null}
              {aiProgress && aiProgress.phase === 'date' ? `正在用网易云核对发行日期：${aiProgress.done || 0} / ${aiProgress.total || '…'} 首（优先取歌曲/专辑 publishTime）` : null}
              {aiProgress && aiProgress.phase === 'request' ? `正在请求 AI：已完成 ${aiProgress.done || 0} / ${aiProgress.total || '…'} 首（同曲多个文件只请求一次）` : null}
              {aiProgress && aiProgress.phase === 'write' ? `正在写入标签：${aiProgress.done || 0} / ${aiProgress.total || 0} 首` : null}
              {aiProgress && aiProgress.phase === 'done' ? '正在整理 AI 结果…' : null}
            </span>
          </div>
          <div className="ai-progress-track">
            <ProgressBar value={aiProgress && aiProgress.total ? Math.min(1, (aiProgress.done || 0) / aiProgress.total) : 0} height={5} />
          </div>
          <button type="button" className="btn btn-soft btn-sm" onClick={cancelAiComplete}>取消</button>
        </div>
      ) : null}
      {library.status === 'error' && library.error ? <div className="lib-scan-error"><AlertCircle size={15} /> 曲库刷新出错：{library.error}</div> : null}

      <div className="lib-content">
        {tracks.length === 0 && !hasSources && tab === 'overview' ? (
          <LibEmpty hasSources={hasSources} onAddRoot={addRoot} onNavigate={onNavigate} onDiscover={() => onNavigate('convert')} />
        ) : null}

        {tab === 'overview' && (tracks.length > 0 || hasSources) ? (
          <div className="lib-overview">
            <div className="lib-sources glass-lite">
              <div className="lib-sources-head">
                <span className="lib-sources-title"><FolderTree size={15} /> 曲库来源</span>
                <span className="lib-sources-note">共 {roots.length} 个文件夹{manualFiles.length ? ` · 单独收录 ${manualFiles.length} 首` : ''}</span>
                {hasSources ? <button type="button" className="btn btn-ghost-danger btn-xs" onClick={() => setClearConfirm(true)}><Trash2 size={13} /> 清空来源</button> : null}
              </div>
              {roots.length ? (
                <div className="lib-root-list">
                  {roots.map((r) => (
                    <span key={r.id} className="lib-root-chip" title={`${r.path}${r.label ? `（${r.label}）` : ''}`}>
                      <FolderOpen size={13} />
                      <span className="lib-root-path">{r.path}</span>
                      {r.label ? <em>{r.label}</em> : null}
                      <button type="button" aria-label={`移除来源 ${r.path}`} title="移除这个来源" onClick={() => removeRoot(r.id)} disabled={libraryBusy}><X size={12} /></button>
                    </span>
                  ))}
                </div>
              ) : <div className="lib-sources-empty">当前只有单独收录的歌曲，没有文件夹来源。</div>}
            </div>

            <div className="lib-toolbar">
              <div className="lib-search">
                <Search size={15} />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="在本地曲库中搜索歌名、歌手、专辑或路径…" aria-label="搜索本地曲库" spellCheck={false} />
                {query ? <button type="button" onClick={() => setQuery('')} aria-label="清空搜索"><X size={14} /></button> : null}
              </div>
              <div className="lib-toolbar-format">
                <Select value={formatFilter} options={formatOptions} onChange={setFormatFilter} ariaLabel="按文件格式筛选" />
              </div>
              <span className="lib-toolbar-count">显示 {filteredTracks.length} / {tracks.length} 首</span>
              {selectedValidCount > 0 ? <button type="button" className="btn btn-ghost btn-xs" onClick={() => setSelectedKeys(new Set())}><X size={13} /> 清空选择（{selectedValidCount}）</button> : null}
            </div>

            {tracks.length === 0 ? (
              <div className="lib-empty is-small glass"><div className="lib-empty-art"><FolderTree size={26} /></div><h3>曲库来源里还没有符合筛选条件的音乐</h3><p>扫描完成，但没有找到音乐文件。可以添加别的文件夹，或者到转换页使用一键检索。</p></div>
            ) : (
              <div className="lib-table glass">
                <div className="lib-row lib-row-head" role="row">
                  <div className="lib-col-check"><CheckBox checked={allVisibleSelected} indeterminate={someVisibleSelected} onChange={toggleAllVisible} ariaLabel="全选当前筛选结果的全部歌曲（不受显示数量限制）" /></div>
                  <span>歌曲 / 歌手</span>
                  <span className="lib-col-album">专辑</span>
                  <span className="lib-col-quality">格式 / 音质</span>
                  <span className="lib-col-time">时长</span>
                  <span className="lib-col-size">大小</span>
                  <span className="lib-col-actions">试听</span>
                </div>
                <div className="lib-rows">
                  {visibleTracks.map((t) => (
                    <LibraryRow
                      key={t.key} track={t} selected={selectedKeys.has(t.key)} onToggle={toggleTrack}
                      onOpen={onOpenOutput} onPlay={handlePlay}
                      isCurrent={player && player.currentPath === t.path} isPlaying={player && player.playing}
                    />
                  ))}
                  {filteredTracks.length === 0 ? (
                    <div className="lib-no-filter"><Search size={22} /><span>没有匹配 “{query}” 的歌曲</span><button type="button" className="btn btn-soft btn-xs" onClick={() => { setQuery(''); setFormatFilter('all'); }}>清除筛选</button></div>
                  ) : null}
                </div>
                {filteredTracks.length > visibleLimit ? (
                  <div className="lib-more"><span className="lib-more-note">当前仅渲染前 {visibleTracks.length} 首；表头全选会选中当前筛选结果的全部 {filteredTracks.length} 首。</span><button type="button" className="btn btn-soft btn-sm" onClick={() => setVisibleLimit((n) => n + 300)}>再显示 300 首（还有 {filteredTracks.length - visibleLimit} 首）</button></div>
                ) : null}
              </div>
            )}
          </div>
        ) : null}

        {tab === 'lyrics' ? <LyricsManager library={library} toast={toast} /> : null}

        {tab === 'organize' ? (
          <div className="org-page">
            {tracks.length === 0 ? (
              <div className="lib-empty is-small glass"><div className="lib-empty-art"><FolderTree size={28} /></div><h3>曲库为空，暂时没有可整理的歌曲</h3><p>先在转换页添加音乐文件夹或使用一键检索，再回来分类整理。</p><button type="button" className="btn btn-soft btn-sm" onClick={() => onNavigate('convert')}>去转换页</button></div>
            ) : (
              <div className="org-grid">
                <section className="glass org-panel">
                  <div className="org-step-title"><span>1</span> 选择分类方式</div>
                  <div className="org-mode-grid">
                    {ORG_MODES.map((m) => {
                      const Icon = m.icon;
                      return (
                        <button key={m.value} type="button" className={cx('org-mode-card', orgMode === m.value && 'is-active')} onClick={() => { setOrgMode(m.value); setOrgReport(null); }}>
                          <span className="org-mode-icon"><Icon size={20} /></span>
                          <span className="org-mode-copy">
                            <b>{m.title}</b>
                            <code>{m.example}</code>
                            <em>{m.desc}</em>
                          </span>
                          <span className="org-radio" aria-hidden="true" />
                        </button>
                      );
                    })}
                  </div>
                  <div className="org-note">
                    <Info size={14} />
                    <span>多歌手合作的歌曲（如 <code>A / B</code>、<code>A feat. B</code>）会为每位歌手各建一个文件夹，并在每个文件夹各放一份。含 <code>&amp;</code> / <code>+</code> 的歌手名若 AI 拿不准是否该拆，会在开始整理前让你确认。同名歌词会放进每个分类目录的「歌词」子文件夹。</span>
                  </div>
                  <div className="org-scope-row">
                    <span className="org-label">整理范围</span>
                    <Segmented
                      options={[
                        { value: 'all', label: `全部曲库（${tracks.length} 首）` },
                        { value: 'selected', label: `已选歌曲（${selectedValidCount} 首）` },
                      ]}
                      value={orgScope}
                      onChange={setOrgScope}
                      disabled={orgBusy}
                    />
                    {orgScope === 'selected' && selectedValidCount === 0 ? <span className="org-hint">还没有在曲库总览里勾选歌曲。</span> : null}
                  </div>
                </section>

                <section className="glass org-panel">
                  <div className="org-step-title"><span>2</span> 目标文件夹</div>
                  <div className="org-target-row">
                    <button type="button" className="path-picker org-path" onClick={pickOrgTarget} disabled={orgBusy} title={orgTarget || '选择目标文件夹'}>
                      <FolderOpen size={15} /><span>{orgTarget || '点击选择目标文件夹…'}</span><em>更改</em>
                    </button>
                  </div>
                  <div className="org-action-row">
                    <span className="org-label">文件处理</span>
                    <Segmented
                      options={[
                        { value: 'copy', label: '复制（保留原文件）' },
                        { value: 'move', label: '移动（整理原目录）' },
                      ]}
                      value={orgAction}
                      onChange={changeOrgAction}
                      disabled={orgBusy}
                    />
                  </div>
                  {orgAction === 'move' ? (
                    <div className="org-warning"><AlertTriangle size={14} /><span>移动后原位置的文件会被移到分类文件夹；多歌手歌曲仍会在每个歌手文件夹各留一份，原位置不再保留。跨磁盘时会先复制再删除源文件，建议先确认目标路径。</span></div>
                  ) : null}
                  <div className="org-add-row">
                    <div>
                      <div className="org-label">整理后把目标目录加入本地曲库</div>
                      <div className="org-hint">{orgAction === 'move' ? '推荐开启：移动后仍可在曲库中看到整理好的歌曲。' : '复制模式下开启会产生副本；如目标目录不是曲库来源，原曲仍保留在曲库中。'}</div>
                    </div>
                    <Switch checked={orgAddTarget} onChange={setOrgAddTarget} disabled={orgBusy} ariaLabel="整理后把目标目录加入本地曲库" />
                  </div>
                  <div className="org-preview">
                    <div className="org-preview-title">整理预览</div>
                    <div className="org-preview-grid">
                      <div><span>范围</span><b>{orgTracks.length} 首</b></div>
                      <div><span>将创建</span><b>约 {orgFolderCount} 个分类文件夹</b></div>
                      <div><span>操作</span><b>{orgAction === 'copy' ? '复制文件' : '移动文件'}</b></div>
                      <div><span>重名处理</span><b>自动加序号，不覆盖</b></div>
                    </div>
                    {orgTracks[0] ? <div className="org-example"><span>目标示例</span><code title={orgExamplePath(orgTracks[0], orgMode, orgTarget, library && library.artistDecisions)}>{orgExamplePath(orgTracks[0], orgMode, orgTarget, library && library.artistDecisions)}</code></div> : null}
                  </div>
                  {orgError ? <div className="org-error"><AlertCircle size={15} /><span>{orgError}</span></div> : null}
                  {orgBusy ? (
                    <div className="org-progress">
                      <div className="org-progress-line"><Spinner size={15} /><span>正在整理歌曲… {orgTaskProgress ? `${orgTaskProgress.done || 0} / ${orgTaskProgress.total || orgTracks.length}` : ''}</span></div>
                      <ProgressBar value={orgTaskProgress && orgTaskProgress.total ? orgTaskProgress.done / orgTaskProgress.total : 0} height={5} />
                    </div>
                  ) : null}
                  {orgReport ? (
                    <div className={cx('org-report', orgReport.failed ? 'has-error' : 'is-good')}>
                      <div className="org-report-head"><CheckCircle2 size={17} /><b>整理完成</b><span>{formatElapsed(orgReport.elapsedMs)}</span></div>
                      <div className="org-report-counts"><span>成功 {orgReport.succeeded} 首</span>{orgReport.copiesCreated ? <span>生成 {orgReport.copiesCreated} 份音频</span> : null}{orgReport.lyricCopied ? <span>复制歌词 {orgReport.lyricCopied} 份</span> : null}<span>跳过 {orgReport.skipped}</span>{orgReport.failed ? <span className="is-bad">失败 {orgReport.failed}</span> : null}{orgReport.lyricErrors && orgReport.lyricErrors.length ? <span className="is-bad">歌词失败 {orgReport.lyricErrors.length}</span> : null}</div>
                      {orgReport.errors && orgReport.errors.length ? <div className="org-report-errors">{orgReport.errors.slice(0, 3).map((e) => <div key={e.path}>{e.title || e.path}：{e.error}</div>)}</div> : null}
                      <div className="org-report-actions">
                        <button type="button" className="btn btn-soft btn-sm" onClick={() => openDir(orgReport.targetDir)}><FolderOpen size={14} /> 打开目标文件夹</button>
                      </div>
                    </div>
                  ) : null}
                  <div className="org-submit-row">
                    <button type="button" className="btn btn-primary btn-start" disabled={!orgTarget || orgTracks.length === 0 || orgBusy || orgAnalyzing || library?.status === 'scanning' || busy} onClick={prepareOrganize}>
                      {orgBusy || orgAnalyzing ? <Spinner size={16} /> : <FolderTree size={16} />} {orgAnalyzing ? '正在检查歌手组合…' : (orgAction === 'copy' ? `开始复制整理（${orgTracks.length} 首）` : `开始移动整理（${orgTracks.length} 首）`)}
                    </button>
                  </div>
                </section>
              </div>
            )}
          </div>
        ) : null}

        {tab === 'rename' ? (
          <div className="rename-page">
            {tracks.length === 0 ? (
              <div className="lib-empty is-small glass"><div className="lib-empty-art"><PencilLine size={28} /></div><h3>曲库为空，暂时没有可改名的歌曲</h3><p>先在转换页添加音乐文件夹或使用一键检索，再回来批量改名。</p><button type="button" className="btn btn-soft btn-sm" onClick={() => onNavigate('convert')}>去转换页</button></div>
            ) : (
              <div className="rename-grid">
                <section className="glass rename-settings">
                  <div className="org-step-title"><span>1</span> 选择命名格式</div>
                  <div className="rename-presets">
                    {RENAME_PRESETS.map((p) => (
                      <button key={p.id} type="button" className={cx('rename-preset', renamePreset === p.id && 'is-active')} onClick={() => choosePreset(p)}>
                        <b>{p.label}</b>
                        <span>{p.id === 'custom' ? '用下方模板自由组合' : p.example}</span>
                      </button>
                    ))}
                  </div>
                  <label className="field rename-template-field">
                    <span className="field-label">文件名模板（可编辑）</span>
                    <input className="text-input" value={renameTemplate} onChange={(e) => { setRenameTemplate(e.target.value); setRenamePreset('custom'); setRenameReport(null); }} placeholder="{title}-{artist}" spellCheck={false} />
                  </label>
                  <div className="rename-tokens">
                    <span>可用占位符：</span>
                    <code>{'{title}'}</code> 歌名、<code>{'{artist}'}</code> 歌手、<code>{'{album}'}</code> 专辑、<code>{'{index}'}</code> 序号
                  </div>
                  <div className="rename-scope-row">
                    <span className="org-label">改名范围</span>
                    <Segmented
                      options={[
                        { value: 'all', label: `全部曲库（${tracks.length} 首）` },
                        { value: 'selected', label: `已选歌曲（${selectedValidCount} 首）` },
                      ]}
                      value={renameScope}
                      onChange={setRenameScope}
                      disabled={renameBusy}
                    />
                    {renameScope === 'selected' && selectedValidCount === 0 ? <span className="org-hint">还没有在曲库总览里勾选歌曲。</span> : null}
                  </div>
                  <div className="rename-note"><Info size={14} /><span>只改文件名，不改歌曲标签，扩展名保持不变。目标重名时会自动加 <code>(1)</code> 等序号，不覆盖原有文件。改名后曲库会自动刷新。</span></div>
                  <div className="rename-summary">
                    {renamePreviewLoading ? <span><Spinner size={14} /> 正在生成预览…</span> : renameError ? <span className="rename-error"><AlertCircle size={14} /> {renameError}</span> : renamePreview ? (
                      <>
                        <span>共 {renamePreview.total} 首：</span>
                        <b>{renamePreview.renameCount} 个将改名</b>
                        <span>· {renamePreview.unchangedCount} 个不变</span>
                        {renamePreview.conflictCount ? <span>· {renamePreview.conflictCount} 个自动加序号</span> : null}
                        {renamePreview.invalidCount ? <span>· {renamePreview.invalidCount} 个格式无效</span> : null}
                      </>
                    ) : null}
                  </div>
                  {renameBusy ? (
                    <div className="org-progress"><div className="org-progress-line"><Spinner size={15} /><span>正在重命名… {renameTaskProgress ? `${renameTaskProgress.done || 0} / ${renameTaskProgress.total || renameTracks.length}` : ''}</span></div><ProgressBar value={renameTaskProgress && renameTaskProgress.total ? renameTaskProgress.done / renameTaskProgress.total : 0} height={5} /></div>
                  ) : null}
                  {renameReport ? (
                    <div className={cx('org-report', renameReport.failed ? 'has-error' : 'is-good')}>
                      <div className="org-report-head"><CheckCircle2 size={17} /><b>批量改名完成</b><span>{formatElapsed(renameReport.elapsedMs || 0)}</span></div>
                      <div className="org-report-counts"><span>成功 {renameReport.renamed}</span><span>跳过 {renameReport.skipped}</span>{renameReport.failed ? <span className="is-bad">失败 {renameReport.failed}</span> : null}</div>
                      {renameReport.errors && renameReport.errors.length ? <div className="org-report-errors">{renameReport.errors.slice(0, 3).map((e) => <div key={e.path}>{e.error}</div>)}</div> : null}
                    </div>
                  ) : null}
                  <button type="button" className="btn btn-primary btn-start rename-start" disabled={!renamePreview || renamePreview.renameCount === 0 || renamePreviewLoading || renameBusy || library?.status === 'scanning' || busy} onClick={() => setRenameConfirm(true)}>
                    {renameBusy ? <Spinner size={16} /> : <PencilLine size={16} />} 开始批量改名{renamePreview ? `（${renamePreview.renameCount} 个）` : ''}
                  </button>
                </section>

                <section className="glass rename-preview-panel">
                  <div className="rename-preview-head"><span>2</span> 改名预览 <em>{renamePreview ? (renamePreview.plan.length < renamePreview.total ? `显示前 ${renamePreview.plan.length} / ${renamePreview.total} 首` : `共 ${renamePreview.total} 首`) : ''}</em></div>
                  {renamePreview && renamePreview.plan.length > 0 ? (
                    <div className="rename-preview-list">
                      {renamePreview.plan.map((p) => (
                        <div key={p.key} className={cx('rename-preview-row', p.status === 'invalid' && 'is-invalid', p.status === 'unchanged' && 'is-unchanged')}>
                          <span className="rename-old" title={p.oldName}>{p.oldName}</span>
                          <ArrowRight size={14} />
                          <span className="rename-new" title={p.newName || '（文件名无效）'}>{p.newName || '（文件名无效）'}</span>
                          {p.status === 'unchanged' ? <span className="rename-tag muted">不变</span> : null}
                          {p.status === 'renamedConflict' ? <span className="rename-tag warn">自动加序号</span> : null}
                          {p.status === 'invalid' ? <span className="rename-tag bad">无效</span> : null}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="rename-preview-empty">
                      <PencilLine size={28} />
                      <span>{renamePreviewLoading ? '正在生成预览…' : '输入或选择命名格式后，这里会显示改名前后对比。'}</span>
                    </div>
                  )}
                </section>
              </div>
            )}
          </div>
        ) : null}

        {tab === 'duplicates' ? (
          <div className="dup-page">
            <section className="glass dup-hero">
              <div className="dup-hero-copy">
                <div className="org-step-title no-border"><span><Copy size={15} /></span> 一键查询重复歌曲</div>
                <p>歌曲按<strong>文件内容哈希（完全重复）</strong>与<strong>歌名 + 歌手 + 时长相符（疑似同曲，不同格式或音质）</strong>分组。多歌手分类副本不计入歌曲总数、自动跳过；其它多歌手合作重复组会先请你确认。<strong>.lrc 歌词已独立到「歌词管理」</strong>，不再混在歌曲查重里。</p>
                <div className="dup-hero-points">
                  <span><Check size={13} /> 完全重复：文件字节内容相同</span>
                  <span><Check size={13} /> 疑似同曲：歌名 + 歌手 + 时长相符</span>
                  <span><Check size={13} /> 歌词去重：请到「歌词管理」标签页</span>
                  <span><Check size={13} /> 每组由你选择保留哪一份；永不自动删除</span>
                </div>
              </div>
              <div className="dup-hero-action">
                <button type="button" className="btn btn-primary" onClick={runDuplicateScan} disabled={dupBusy || dupTrashBusy || tracks.length === 0 || library?.status === 'scanning'}>
                  {dupBusy ? <Spinner size={16} /> : <Copy size={16} />} {dupBusy ? '正在查重…' : dupResult ? '重新查询重复' : '一键查询重复歌曲'}
                </button>
                {dupBusy && dupTaskProgress ? (
                  <div className="dup-busy-progress">
                    <div className="dup-busy-line"><span>正在计算文件指纹 {dupTaskProgress.done || 0} / {dupTaskProgress.total || '…'}</span><span>{dupTaskProgress.current || ''}</span></div>
                    <ProgressBar value={dupTaskProgress.total ? dupTaskProgress.done / dupTaskProgress.total : 0} height={5} />
                  </div>
                ) : null}
                {!dupBusy && dupResult ? <div className="dup-result-line">查重完成：歌曲 {dupResult.groups.length} 组（完全重复 {dupResult.exactGroups} 组 · 疑似同曲 {dupResult.similarGroups} 组）{dupResult.lyricGroups?.length ? ` · 歌词 ${dupResult.lyricGroups.length} 组` : ''}</div> : null}
              </div>
            </section>
            {dupError ? <div className="org-error"><AlertCircle size={15} /><span>{dupError}</span></div> : null}
            {library.scannedAt > (dupResult?.generatedAt || 0) && dupResult ? <div className="dup-stale"><AlertTriangle size={14} /> 曲库在查重后有更新，当前结果可能不完整，建议重新查询重复歌曲。</div> : null}
            {hiddenArtistCopyTracks > 0 || copyPlan ? (
              <div className="glass dup-copy-panel">
                <div className="dup-copy-panel-head">
                  <div>
                    <b>分类副本管理</b>
                    <span>当前隐藏 <strong>{hiddenArtistCopyTracks}</strong> 个多歌手分类副本（不计入歌曲总数）。每个歌手目录各保留一份；重复整理产生的多余副本可以检测并一键清理。</span>
                  </div>
                  <button type="button" className="btn btn-soft btn-sm" onClick={detectArtistCopyCleanup} disabled={copyPlanBusy || copyCleanupBusy || library?.status === 'scanning'}>
                    {copyPlanBusy ? <Spinner size={14} /> : <ScanSearch size={14} />} {copyPlanBusy ? '正在检测…' : '检测多余分类副本'}
                  </button>
                </div>
                {copyPlan ? (
                  copyPlan.totalRedundant > 0 ? (
                    <div className="dup-copy-plan">
                      <div className="dup-copy-plan-line">发现 <b>{copyPlan.affectedSongs}</b> 首歌有 <b>{copyPlan.totalRedundant}</b> 个多余分类副本；清理后保留 <b>{copyPlan.totalKept}</b> 个（每首歌 1 个主文件 + 每位歌手目录 1 份）。</div>
                      <div className="dup-copy-plan-samples">
                        {copyPlan.groups.slice(0, 6).map((g) => <span key={g.key} title={g.redundantFiles?.join('、')}>{g.title}：{g.total} → 保留 {g.kept}，清理 {g.redundant}</span>)}
                        {copyPlan.groups.length > 6 ? <span>…等 {copyPlan.groups.length} 首</span> : null}
                      </div>
                      <div className="dup-copy-plan-actions">
                        <button type="button" className="btn btn-ghost-danger btn-sm" onClick={() => setCopyCleanupConfirm(true)} disabled={copyCleanupBusy}>
                          {copyCleanupBusy ? <Spinner size={14} /> : <Trash2 size={14} />} {copyCleanupBusy ? '正在清理…' : `一键清理 ${copyPlan.totalRedundant} 个多余副本`}
                        </button>
                      </div>
                    </div>
                  ) : <div className="dup-copy-plan is-clean"><CheckCircle2 size={15} /> 没有发现重复整理产生的多余分类副本。</div>
                ) : null}
              </div>
            ) : null}

            {tracks.length === 0 ? (
              <div className="lib-empty is-small glass"><div className="lib-empty-art"><Copy size={28} /></div><h3>曲库为空，暂时无法查重</h3><p>先在转换页添加音乐文件夹或使用一键检索，再回来查询重复歌曲。</p><button type="button" className="btn btn-soft btn-sm" onClick={() => onNavigate('convert')}>去转换页</button></div>
            ) : dupBusy && !dupResult ? (
              <div className="dup-loading glass"><Spinner size={24} /><span>正在查找重复歌曲，请稍候…</span><em>只会对可能存在重复的文件计算 SHA-256 指纹。</em></div>
            ) : dupResult && dupResult.groups.length === 0 ? (
              <div className="lib-empty is-small glass"><div className="lib-empty-art is-success"><CheckCircle2 size={28} /></div><h3>没有发现重复歌曲</h3><p>已检查 {dupResult.scannedTracks} 首本地歌曲{dupResult.artistCopySkipped ? `；另有 ${dupResult.artistCopySkipped} 个多歌手分类副本已折叠跳过，不会当作重复清理` : ''}。歌词重复请到「歌词管理」里检测。</p></div>
            ) : dupResult ? (
              <>
                <div className="dup-summary">
                  <span className="dup-sumary-pill">歌曲 <b>{dupResult.groups.length}</b> 组</span>
                  <span className="dup-sumary-pill">按建议将保留 <b>{dupKeptCount}</b> 个文件</span>
                  <span className="dup-sumary-pill is-warn">待清理 <b>{dupToRemove.length}</b> 个文件</span>
                  <span className="dup-summary-note">点选每组“保留”的版本；建议保留优先无 (1) 的原文件。标「待确认」的多歌手组需先确认，才会计入清理。</span>
                </div>
                {dupResult.artistCopySkipped ? (
                  <details className="dup-copy-fold dup-skipped-note">
                    <summary><CheckCircle2 size={14} /> 已折叠分类副本 {(dupResult.artistCopyGroupCount || 0) + (dupResult.artistCopyLyricGroupCount || 0)} 组（{dupResult.artistCopySkipped} 个文件）——不当作重复，不计入待清理 <span>展开查看</span></summary>
                    <div className="dup-copy-fold-list">
                      {(dupResult.artistCopyGroups || []).slice(0, 40).map((g) => <div key={g.id}>{g.title} <em>· {g.tracks.length} 个文件</em></div>)}
                      {(dupResult.artistCopyGroups || []).length > 40 ? <div>…等 {dupResult.artistCopyGroups.length} 组</div> : null}
                    </div>
                  </details>
                ) : null}
                {dupResult.groups.length > 0 ? (
                  <div className="dup-group-list">
                    {dupResult.groups.map((g) => {
                      const pendingArtist = Boolean(g.needsArtistConfirm) && !dupArtistConfirmed[g.id];
                      const keep = pendingArtist ? null : (keepMap[g.id] || g.suggestedKeepKey || g.tracks[0].key);
                      const hashCounts = sameHashCounts(g);
                      const changedSuggestion = !pendingArtist && keep !== g.suggestedKeepKey;
                      return (
                        <div key={g.id} className={cx('dup-group glass', g.kind === 'exact' ? 'is-exact' : 'is-similar', pendingArtist && 'is-pending')}>
                          <div className="dup-group-head">
                            <span className={cx('dup-kind', g.kind === 'exact' ? 'is-exact' : 'is-similar')}>{g.kind === 'exact' ? '完全重复' : '疑似同曲'}</span>
                            {pendingArtist ? <span className="dup-kind is-pending">多歌手 · 待确认</span> : null}
                            <div className="dup-group-title"><b title={g.title}>{g.title || '未知歌曲'}</b><span>{g.artist || '未知歌手'}</span></div>
                            <span className="dup-group-count">{g.tracks.length} 个文件</span>
                            {pendingArtist ? (
                              <button type="button" className="btn btn-soft btn-xs dup-confirm-btn" onClick={() => setDupArtistConfirmed((prev) => ({ ...prev, [g.id]: true }))}><CheckCircle2 size={12} /> 确认这是重复文件</button>
                            ) : changedSuggestion ? (
                              <button type="button" className="btn btn-ghost btn-xs" onClick={() => resetSuggestion(g)}><RotateCcw size={12} /> 恢复建议保留</button>
                            ) : <span className="dup-suggest-tag"><CheckCircle2 size={12} /> 已按音质建议保留</span>}
                          </div>
                          {pendingArtist ? (
                            <div className="dup-artist-warning"><AlertTriangle size={14} /> <span>这首歌的歌手字段包含多位歌手，可能是「多歌手分类副本」。请确认它们确实是重复文件后，再选保留哪一份并计入清理；拿不准就保留全部并跳过。</span></div>
                          ) : null}
                          <div className="dup-tracks">
                            {g.tracks.map((t) => {
                              const isKeep = keep === t.key;
                              const sameContent = t.sha256 && hashCounts.get(t.sha256) > 1;
                              return (
                                <label key={t.key} className={cx('dup-track', pendingArtist ? 'is-pending' : isKeep ? 'is-keep' : 'is-remove')}>
                                  <input type="radio" name={`keep-${g.id}`} disabled={pendingArtist} checked={isKeep} onChange={() => chooseKeep(g.id, t.key)} />
                                  <span className="dup-radio" aria-hidden="true" />
                                  <span className={`dup-fmt tone-${formatTone(t.format)}`}>{formatFormat(t.format)}</span>
                                  <span className="dup-track-main">
                                    <span className="dup-track-name" title={t.fileName}>{t.fileName}{!pendingArtist && t.key === g.suggestedKeepKey ? <em>建议保留</em> : null}{sameContent ? <em className="same">内容完全相同</em> : null}</span>
                                    <span className="dup-track-meta">{qualityLine(t)} · {formatBytes(t.size)} · {durationClock(t.durationMs)}</span>
                                    <span className="dup-track-path" title={t.path}>{t.path}</span>
                                  </span>
                                  <span className={cx('dup-keep-state', pendingArtist ? 'is-pending' : isKeep ? 'is-keep' : 'is-remove')}>{pendingArtist ? '待确认' : isKeep ? '保留' : '待清理'}</span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
                <div className="dup-actionbar glass">
                  <div><b>将保留 {dupKeptCount} 个文件</b><span> · 把另外 {dupToRemove.length} 个未保留的副本移入回收站</span></div>
                  <div className="dup-actionbar-buttons">
                    <button type="button" className="btn btn-soft btn-sm" onClick={() => setKeepMap(Object.fromEntries((dupResult.groups || []).map((g) => [g.id, g.suggestedKeepKey || (g.tracks[0] && g.tracks[0].key)])))}><RotateCcw size={14} /> 全部恢复建议</button>
                    <button type="button" className="btn btn-danger" disabled={dupToRemove.length === 0 || dupTrashBusy || dupBusy} onClick={() => setDupConfirm(true)}>
                      {dupTrashBusy ? <Spinner size={15} /> : <Trash2 size={15} />} 清理未保留的 {dupToRemove.length} 个副本
                    </button>
                  </div>
                </div>
              </>
            ) : null}
          </div>
        ) : null}
      </div>

      <ConfirmDialog
        open={clearConfirm} tone="danger" title="清空本地曲库来源？"
        message="会移除所有曲库来源、单独收录的歌曲和已建立的曲库索引，但不会删除磁盘上的任何音乐文件。该操作可以在之后通过重新导入恢复。"
        confirmLabel={clearBusy ? '清空中…' : '清空来源'} cancelLabel="取消" loading={clearBusy}
        onConfirm={doClearSources} onCancel={() => setClearConfirm(false)}
      />
      <ConfirmDialog
        open={orgConfirm}
        title={orgAction === 'copy' ? '开始复制整理？' : '开始移动整理？'}
        message={`将 ${orgTracks.length} 首歌曲按「${orgModeInfo.title}」${orgAction === 'copy' ? '复制' : '移动'}到：\n${orgTarget}\n重名文件会自动加序号，不会覆盖。${orgAction === 'move' ? '移动后原位置的这些文件会被移走。' : ''}`}
        confirmLabel={orgAction === 'copy' ? `开始复制（${orgTracks.length} 首）` : `开始移动（${orgTracks.length} 首）`}
        cancelLabel="再检查一下"
        onConfirm={startOrganize} onCancel={() => setOrgConfirm(false)}
      />
      <ConfirmDialog
        open={renameConfirm}
        title="开始批量改名？"
        message={`将按模板 ${renameTemplate} 处理 ${renamePreview?.total || 0} 首歌曲，其中 ${renamePreview?.renameCount || 0} 个会改名。只修改文件名，不改标签；重名会自动加序号，不覆盖。`}
        confirmLabel={`确认改名（${renamePreview?.renameCount || 0} 个）`}
        cancelLabel="取消"
        onConfirm={doRename} onCancel={() => setRenameConfirm(false)}
      />
      <ConfirmDialog
        open={dupConfirm} tone="danger"
        title={`把 ${dupToRemove.length} 个重复副本移入回收站？`}
        message="这些是你没有选择保留的重复文件。移动后原文件进入 Windows 回收站，可以从回收站恢复。各组标记为“保留”的文件不会被处理。"
        confirmLabel={dupTrashBusy ? '清理中…' : `移入回收站（${dupToRemove.length} 个）`}
        cancelLabel="取消" loading={dupTrashBusy}
        onConfirm={doTrashDuplicates} onCancel={() => setDupConfirm(false)}
      />
      <ConfirmDialog
        open={copyCleanupConfirm} tone="danger"
        title={`把 ${copyPlan?.totalRedundant || 0} 个多余分类副本移入回收站？`}
        message="只会清理重复整理产生的多余副本：每首歌保留 1 个主文件，并在每位歌手目录各保留 1 份。移动后原文件进入 Windows 回收站，可从回收站恢复；不会删除歌手目录里唯一的副本。"
        confirmLabel={copyCleanupBusy ? '清理中…' : `清理多余副本（${copyPlan?.totalRedundant || 0} 个）`}
        cancelLabel="取消" loading={copyCleanupBusy}
        onConfirm={cleanupArtistCopiesNow} onCancel={() => setCopyCleanupConfirm(false)}
      />
      <ConfirmDialog
        open={undoConfirm} tone="default"
        title="撤销上一步操作？"
        message={`将撤销：${undoInfo.items?.[0]?.label || '上一步操作'}。\n会尽量把移动/改名的文件恢复到原位置，并把新建的副本移入回收站；遇到同名冲突会跳过并提示。最多保留最近 10 步操作；AI 写入的撤销仍在 AI 结果窗口里。`}
        confirmLabel={undoBusy ? '撤销中…' : '确认撤销'}
        cancelLabel="取消" loading={undoBusy}
        onConfirm={doUndoNow} onCancel={() => setUndoConfirm(false)}
      />
      <ConfirmDialog
        open={aiConfirm}
        title="使用 AI 补全歌曲信息？"
        message={`将对你在曲库总览中勾选的 ${selectedValidCount} 首歌曲调用你在设置中配置的 AI API。\n只发送歌名、歌手、专辑、时长等元数据，不上传音频；仅支持写入 FLAC / MP3，NCM 等其它格式会自动跳过。\n只补空白字段：副标题、发行日期、流派、语言；已有标签不覆盖，feat. 嘉宾会移到副标题。\n同一首歌的多个文件只请求一次；API 费用由你的账户承担；重复内容会缓存，只有 AI 拿不准的才让你确认。`}
        confirmLabel="开始 AI 补全"
        cancelLabel="取消"
        onConfirm={runAiComplete} onCancel={() => setAiConfirm(false)}
      />
      <AiCompletionModal
        open={Boolean(aiResult)} result={aiResult}
        onClose={() => setAiResult(null)} toast={toast}
      />
      <MetadataFillModal
        open={Boolean(metaFillTargets)} targets={metaFillTargets || []}
        onClose={() => setMetaFillTargets(null)} toast={toast}
      />
      {artistPending ? (
        <Modal open={Boolean(artistPending)} onClose={cancelArtistDecisions} width={680} className="artist-split-modal" labelledBy="artist-split-title">
          <ModalHeader
            icon={User} id="artist-split-title" title="确认歌手字段的拆分方式"
            subtitle="检测到可能属于组合名的「&」或「+」。AI 没把握时会请你确认，确认后会记住这个歌手，之后不再重复询问或扣费。"
            onClose={cancelArtistDecisions}
          />
          <div className="as-body">
            <div className="as-note"><Info size={14} /><span>选择「组合不拆」或「多位歌手合作」后才会继续整理；「按歌手 → 专辑」也会按同样的拆分结果建立目录。</span></div>
            {artistPending.map((p) => (
              <div className="as-item" key={p.token}>
                <div className="as-token">
                  <span>待确认歌手字段</span>
                  <b>{p.token}</b>
                  {p.raws && p.raws.length ? <em>出现在：{p.raws.join('；')}</em> : null}
                </div>
                {p.reason ? <div className="as-reason">{p.reason}{typeof p.confidence === 'number' ? `（AI 置信度 ${Math.round(p.confidence * 100)}%）` : ''}</div> : null}
                <div className="as-options">
                  <button type="button" className={cx('as-option', artistDraft[p.token] === 'group' && 'is-active')} onClick={() => setArtistDraft((prev) => ({ ...prev, [p.token]: 'group' }))}>
                    <b>这是一个组合 / 乐队名，不拆</b>
                    <span>文件夹：{p.token}</span>
                  </button>
                  <button type="button" className={cx('as-option', artistDraft[p.token] === 'split' && 'is-active')} onClick={() => setArtistDraft((prev) => ({ ...prev, [p.token]: 'split' }))}>
                    <b>这是多位歌手合作，拆开</b>
                    <span>文件夹：{splitAmbiguousClient(p.token).join(' / ') || p.token}</span>
                  </button>
                </div>
              </div>
            ))}
            <div className="as-footer">
              <button type="button" className="btn btn-soft" onClick={cancelArtistDecisions}>取消</button>
              <button type="button" className="btn btn-primary" disabled={artistPending.some((p) => !artistDraft[p.token])} onClick={confirmArtistDecisions}>
                <CheckCircle2 size={16} /> 确认拆分方式并继续整理
              </button>
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
