import { useCallback, useEffect, useRef, useState } from 'react';
import { FileUp, LoaderCircle } from 'lucide-react';
import TitleBar from './components/TitleBar';
import Sidebar from './components/Sidebar';
import PlayerBar from './components/PlayerBar';
import Toasts from './components/Toasts';
import ConverterPage from './pages/ConverterPage';
import NetEasePage from './pages/NetEasePage';
import HistoryPage from './pages/HistoryPage';
import SettingsPage from './pages/SettingsPage';
import LibraryPage from './pages/LibraryPage';
import MetadataFillModal from './components/MetadataFillModal';
import MediaToolsModal from './components/MediaToolsModal';
import WatcherPromptModal from './components/WatcherPromptModal';
import { cx } from './lib/format';

const PAGE_TITLES = {
  convert: '转换',
  netease: '网易云音乐',
  library: '歌曲管理',
  history: '历史记录',
  settings: '设置',
};

function Background() {
  return (
    <div className="backdrop" aria-hidden="true">
      <span className="blob blob-1" />
      <span className="blob blob-2" />
      <span className="blob blob-3" />
      <span className="blob blob-4" />
      <span className="backdrop-sheen" />
    </div>
  );
}

function DropOverlay() {
  return (
    <div className="drop-overlay">
      <div className="drop-overlay-inner">
        <div className="drop-orb"><FileUp size={38} /></div>
        <div className="drop-title">松开鼠标，导入歌曲</div>
        <div className="drop-sub">支持 NCM 文件或整个文件夹 · 自动查找子目录</div>
      </div>
    </div>
  );
}

export default function App() {
  const [settings, setSettings] = useState(null);
  const [appInfo, setAppInfo] = useState(null);
  const [page, setPage] = useState('convert');
  const [items, setItems] = useState([]);
  const itemsRef = useRef(items);
  const [results, setResults] = useState({});
  const resultsRef = useRef(results);
  const [queueState, setQueueState] = useState(null);
  const queueRef = useRef(queueState);
  const [downloadState, setDownloadState] = useState(null);
  const downloadRef = useRef(downloadState);
  const [history, setHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const scanningRef = useRef(false);
  const [scanProgress, setScanProgress] = useState({ done: 0, total: 0, current: '' });
  const [sources, setSources] = useState([]);
  const sourcesRef = useRef(sources);
  const [library, setLibrary] = useState(null);
  const [libraryProgress, setLibraryProgress] = useState(null);
  const [metaFillTargets, setMetaFillTargets] = useState(null);
  const [mediaToolRequest, setMediaToolRequest] = useState(null);
  const [watchPaths, setWatchPaths] = useState([]);
  const [watchBusy, setWatchBusy] = useState(false);
  const [autoConvertSeed, setAutoConvertSeed] = useState(null);
  const [toasts, setToasts] = useState([]);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const [playerTrack, setPlayerTrack] = useState(null);
  const [playerPlaying, setPlayerPlaying] = useState(false);
  const playerRef = useRef(null);
  const toastSeq = useRef(0);
  const prevQueue = useRef({ status: 'idle', jobId: null });
  const prevDownload = useRef({ status: 'idle', jobId: null });

  useEffect(() => { itemsRef.current = items; }, [items]);
  useEffect(() => { resultsRef.current = results; }, [results]);
  useEffect(() => { queueRef.current = queueState; }, [queueState]);
  useEffect(() => { downloadRef.current = downloadState; }, [downloadState]);
  useEffect(() => { sourcesRef.current = sources; }, [sources]);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const r = await window.omni.watcher.getPending();
        if (alive && r && Array.isArray(r.pending) && r.pending.length) setWatchPaths(r.pending);
      } catch { /* watcher is optional */ }
    };
    load();
    let off = () => {};
    try { off = window.omni.watcher.onNewFiles(() => load()); } catch { /* ignore */ }
    return () => { alive = false; try { if (typeof off === 'function') off(); } catch { /* ignore */ } };
  }, []);

  const dismissToast = useCallback((id) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toast = useCallback((message, type = 'info', detail = '') => {
    const id = ++toastSeq.current;
    setToasts((prev) => [...prev.slice(-3), { id, message, type, detail }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), type === 'error' ? 5600 : 3800);
  }, []);

  const updateSettings = useCallback(async (patch) => {
    try {
      const next = await window.omni.settings.update(patch);
      setSettings(next);
      return next;
    } catch (err) {
      toast(err.message || '保存设置失败', 'error');
      return null;
    }
  }, [toast]);

  const refreshHistory = useCallback(async () => {
    try {
      const list = await window.omni.history.list();
      setHistory(Array.isArray(list) ? list : []);
    } catch (err) {
      // Keep the last known list; a toast on every retry would be noisy.
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  // Initial load + main-process event subscriptions.
  useEffect(() => {
    let alive = true;
    const offs = [];
    (async () => {
      try {
        const [s, info] = await Promise.all([window.omni.settings.get(), window.omni.app.info()]);
        if (!alive) return;
        setSettings(s);
        setAppInfo(info);
      } catch (err) {
        if (alive) toast(err.message || '初始化失败', 'error');
      }
    })();
    refreshHistory();

    offs.push(window.omni.files.onScanProgress((p) => {
      if (alive) setScanProgress(p);
    }));
    offs.push(window.omni.convert.onUpdate((s) => { if (alive) handleConvertUpdate(s); }));
    offs.push(window.omni.history.onChanged(() => { if (alive) refreshHistory(); }));
    offs.push(window.omni.netease.onDownloadUpdate((s) => { if (alive) handleDownloadUpdate(s); }));
    offs.push(window.omni.netease.onSessionChange((s) => { /* page refreshes session itself */ }));
    offs.push(window.omni.library.onUpdate((s) => { if (alive) setLibrary(s); }));
    offs.push(window.omni.library.onProgress((p) => { if (alive) setLibraryProgress(p); }));

    window.omni.library.state().then((s) => { if (alive) setLibrary(s); }).catch(() => {});

    window.omni.convert.getState().then((s) => {
      if (!alive || !s || !s.jobId) return;
      // Only restore a job that is still in flight; finished jobs stay in history.
      if (s.status === 'running') {
        prevQueue.current = { status: 'running', jobId: s.jobId };
        setQueueState(s);
        setResults((prev) => {
          const next = { ...prev };
          for (const [k, v] of Object.entries(s.items || {})) next[k] = { ...v };
          return next;
        });
      }
    }).catch(() => {});
    window.omni.netease.downloadState().then((s) => {
      if (!alive || !s || !s.jobId) return;
      prevDownload.current = { status: s.status === 'running' ? 'running' : s.status, jobId: s.jobId };
      setDownloadState(s);
    }).catch(() => {});

    return () => {
      alive = false;
      for (const off of offs) {
        try { if (typeof off === 'function') off(); } catch { /* ignore */ }
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleConvertUpdate = useCallback((s) => {
    setQueueState(s);
    setResults((prev) => {
      const next = { ...prev };
      for (const [k, v] of Object.entries(s.items || {})) next[k] = { ...v };
      return next;
    });
    if (s.status === 'running') {
      prevQueue.current = { status: 'running', jobId: s.jobId };
      return;
    }
    if (!['completed', 'cancelled'].includes(s.status)) return;
    const wasRunning = prevQueue.current.status === 'running' && prevQueue.current.jobId === s.jobId;
    prevQueue.current = { status: s.status, jobId: s.jobId };
    if (!wasRunning) return;

    setItems((prev) => prev.map((it) => {
      const r = s.items && s.items[it.key];
      if (!r) return it;
      if (r.status === 'failed') return it.selected ? it : { ...it, selected: true };
      if (r.status === 'success' || r.status === 'skipped' || r.status === 'cancelled') {
        return it.selected ? { ...it, selected: false } : it;
      }
      return it;
    }));

    if (s.status === 'cancelled') {
      toast(s.completed ? `已取消转换，已完成 ${s.completed} 首` : '已取消转换', 'info');
    } else if (s.failed > 0) {
      toast(`转换完成：成功 ${s.completed} 首，失败 ${s.failed} 首`, 'error', '可点击结果栏里的“重试失败”，或点开歌曲查看失败原因');
    } else if (s.skipped > 0) {
      toast(`转换完成：成功 ${s.completed} 首，跳过 ${s.skipped} 首`, 'success', '被跳过的歌曲保留了目录里原有的文件');
    } else if (s.completed > 0) {
      toast(`转换完成，${s.completed} 首歌曲已经就绪`, 'success');
    }
  }, [toast]);

  const handleDownloadUpdate = useCallback((s) => {
    setDownloadState(s);
    if (s.status === 'running') {
      prevDownload.current = { status: 'running', jobId: s.jobId };
      return;
    }
    if (!['completed', 'cancelled'].includes(s.status)) return;
    const wasRunning = prevDownload.current.status === 'running' && prevDownload.current.jobId === s.jobId;
    prevDownload.current = { status: s.status, jobId: s.jobId };
    if (!wasRunning) return;
    const list = Object.values(s.items || {});
    const success = list.filter((x) => x.status === 'success').length;
    const failed = list.filter((x) => x.status === 'failed').length;
    const skipped = list.filter((x) => x.status === 'skipped').length;
    if (s.status === 'cancelled') {
      toast(success ? `已取消下载，已成功 ${success} 首` : '已取消下载', 'info');
    } else if (failed > 0) {
      toast(`下载结束：成功 ${success} 首，失败 ${failed} 首`, 'error', '点击“任务详情”可以看到每一首的具体原因');
    } else if (success > 0) {
      toast(`下载完成，${success} 首歌曲已保存`, 'success', skipped ? `另有 ${skipped} 首同名文件已跳过` : '');
    }
  }, [toast]);

  const addPaths = useCallback(async (rawPaths) => {
    if (!rawPaths || !rawPaths.length) return;
    if (queueRef.current && queueRef.current.status === 'running') {
      toast('正在转换歌曲，请等待完成或取消后再添加', 'info');
      return;
    }
    if (scanningRef.current) {
      toast('正在扫描上一个文件夹，请稍候', 'info');
      return;
    }
    scanningRef.current = true;
    setScanning(true);
    setScanProgress({ done: 0, total: 0, current: '' });
    let addedItems = [];
    try {
      const res = await window.omni.files.scan(rawPaths);
      setSources((prev) => {
        const seen = new Set(prev.map((p) => p.toLowerCase()));
        const next = [...prev];
        for (const p of rawPaths) {
          if (typeof p !== 'string' || !p) continue;
          const lower = p.toLowerCase();
          if (!seen.has(lower)) { seen.add(lower); next.push(p); }
        }
        return next;
      });
      const existing = new Set(itemsRef.current.map((it) => it.key));
      const fresh = [];
      for (const it of res.items || []) {
        if (existing.has(it.key)) continue;
        existing.add(it.key);
        fresh.push({ ...it, selected: !it.error });
      }
      addedItems = fresh;
      if (fresh.length) {
        setItems((prev) => [...prev, ...fresh]);
        setPage('convert');
      }
      const invalidNew = fresh.filter((it) => it.error).length;
      if (res.ignoredFiles > 0) toast(`已忽略 ${res.ignoredFiles} 个非 NCM 文件`, 'info');
      if (res.truncated) toast('NCM 文件超过 5000 首，本次只载入了前 5000 首', 'info');
      if (res.errors && res.errors.length) toast('部分路径无法读取', 'error', res.errors.slice(0, 2).join('；'));
      if (fresh.length > 0) {
        toast(`已载入 ${fresh.length} 首歌曲${invalidNew ? `，其中 ${invalidNew} 个无法识别` : ''}`, invalidNew ? 'info' : 'success',
          invalidNew ? '无法识别的文件会显示在列表里，点开可以看到原因' : '在列表里勾选想转换的歌曲');
      } else if (res.items && res.items.length > 0) {
        toast(`${res.items.length} 首歌曲已经在列表里了`, 'info');
      } else if (!res.errors || res.errors.length === 0) {
        toast('没有找到 .ncm 文件', 'info', '请确认文件夹里放着网易云音乐下载的 .ncm 文件');
      }
    } catch (err) {
      toast(err.message || '扫描文件失败', 'error');
    } finally {
      scanningRef.current = false;
      setScanning(false);
    }
    return addedItems;
  }, [toast]);

  const handleAddFiles = useCallback(async () => {
    try {
      const paths = await window.omni.dialog.pickFiles();
      if (paths && paths.length) await addPaths(paths);
    } catch (err) { toast(err.message || '无法打开文件选择器', 'error'); }
  }, [addPaths, toast]);

  const handleAddFolders = useCallback(async () => {
    try {
      const paths = await window.omni.dialog.pickFolders();
      if (paths && paths.length) await addPaths(paths);
    } catch (err) { toast(err.message || '无法打开文件夹选择器', 'error'); }
  }, [addPaths, toast]);

  const openMediaTool = useCallback((mode = 'trim', paths = []) => {
    setMediaToolRequest({ mode, paths, requestId: Date.now() + Math.random() });
    setPage('convert');
  }, []);

  const dismissWatchPrompt = useCallback(async () => {
    const paths = watchPaths;
    setWatchPaths([]);
    try { await window.omni.watcher.dismiss(paths); } catch { /* ignore */ }
  }, [watchPaths]);

  const convertWatchFiles = useCallback(async (selectedPaths) => {
    if (watchBusy || !selectedPaths.length) return;
    setWatchBusy(true);
    try {
      const fresh = await addPaths(selectedPaths);
      if (!Array.isArray(fresh)) return; // addPaths already showed why it could not add
      const at = Date.now();
      await window.omni.watcher.dismiss(watchPaths);
      setWatchPaths([]);
      const ok = fresh.filter((it) => !it.error);
      if (ok.length) setAutoConvertSeed({ id: at, items: ok });
    } catch (err) { toast(err.message || '加入转换列表失败', 'error'); }
    finally { setWatchBusy(false); }
  }, [watchBusy, watchPaths, addPaths, toast]);

  // Global drag & drop (files or whole folders, including nested folders).
  useEffect(() => {
    const hasFiles = (e) => {
      const types = e.dataTransfer && e.dataTransfer.types;
      return Boolean(types && Array.from(types).includes('Files'));
    };
    const onEnter = (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current += 1;
      setDragging(true);
    };
    const onOver = (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    };
    const onLeave = (e) => {
      if (!hasFiles(e)) return;
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragging(false);
    };
    const onDrop = (e) => {
      e.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      const paths = [];
      for (const f of files) {
        try { const p = window.omni.getPathForFile(f); if (p) paths.push(p); } catch { /* ignore */ }
      }
      const mediaExtRe = /\.(?:mp3|flac|wav|m4a|aac|ogg|opus|wma|aiff|aif|ape|mp4|mkv|mov|avi|webm|ts|m4v|wmv|flv|mpg|mpeg|3gp)$/i;
      const videoExtRe = /\.(?:mp4|mkv|mov|avi|webm|ts|m4v|wmv|flv|mpg|mpeg|3gp)$/i;
      if (paths.length && paths.every((p) => mediaExtRe.test(p))) {
        openMediaTool(paths.some((p) => videoExtRe.test(p)) ? 'video' : 'trim', paths);
        return;
      }
      if (paths.length) addPaths(paths);
      else toast('没有读到拖入的文件路径，请点击按钮选择', 'error');
    };
    window.addEventListener('dragenter', onEnter, true);
    window.addEventListener('dragover', onOver, true);
    window.addEventListener('dragleave', onLeave, true);
    window.addEventListener('drop', onDrop, true);
    return () => {
      window.removeEventListener('dragenter', onEnter, true);
      window.removeEventListener('dragover', onOver, true);
      window.removeEventListener('dragleave', onLeave, true);
      window.removeEventListener('drop', onDrop, true);
    };
  }, [addPaths, openMediaTool, toast]);

  const handleSelectItem = useCallback((key, checked) => {
    setItems((prev) => prev.map((it) => (it.key === key && !it.error ? { ...it, selected: checked } : it)));
  }, []);
  const handleSelectAll = useCallback((checked) => {
    setItems((prev) => prev.map((it) => (it.error ? it : { ...it, selected: checked })));
  }, []);
  const handleSelectMany = useCallback((keys, checked) => {
    const set = new Set(keys);
    setItems((prev) => prev.map((it) => (set.has(it.key) && !it.error ? { ...it, selected: checked } : it)));
  }, []);
  const handleUpdateItem = useCallback(async (key, fields) => {
    setItems((prev) => prev.map((it) => (it.key === key ? { ...it, ...fields, edited: true } : it)));
  }, []);
  const handleTagged = useCallback(async (key, fields, res) => {
    setItems((prev) => prev.map((it) => (it.key === key ? { ...it, ...fields, edited: true } : it)));
    setResults((prev) => {
      const cur = prev[key];
      if (!cur) return prev;
      const nextAudio = res && res.audio ? {
        durationMs: res.audio.durationMs, sampleRate: res.audio.sampleRate, channels: res.audio.channels,
        bitsPerSample: res.audio.bitsPerSample, bitrate: res.audio.bitrate, fileSize: res.audio.fileSize,
        container: res.audio.container,
      } : cur.audio;
      return { ...prev, [key]: { ...cur, meta: { ...(cur.meta || {}), ...fields }, audio: nextAudio } };
    });
  }, []);
  const handleRemoveItem = useCallback((key) => {
    if (queueRef.current && queueRef.current.status === 'running') return;
    setItems((prev) => prev.filter((it) => it.key !== key));
    setResults((prev) => { const next = { ...prev }; delete next[key]; return next; });
  }, []);
  const handleRefreshList = useCallback(async () => {
    if (queueRef.current && queueRef.current.status === 'running') {
      toast('正在转换歌曲，请等待完成或取消后再刷新', 'info');
      return;
    }
    if (scanningRef.current) { toast('正在扫描，请稍候', 'info'); return; }
    let paths = sourcesRef.current.slice();
    if (!paths.length) paths = Array.from(new Set(itemsRef.current.map((i) => i.sourcePath).filter(Boolean)));
    if (!paths.length) { toast('当前没有可刷新的来源', 'info'); return; }
    scanningRef.current = true;
    setScanning(true);
    setScanProgress({ done: 0, total: 0, current: '' });
    try {
      const res = await window.omni.files.scan(paths);
      const prev = itemsRef.current;
      const prevMap = new Map(prev.map((i) => [i.key, i]));
      let added = 0; let removed = 0; let updated = 0;
      const nextItems = [];
      for (const ni of res.items || []) {
        const old = prevMap.get(ni.key);
        if (old) {
          const keepEdits = Boolean(old.edited) && !ni.error;
          const merged = {
            ...ni,
            ...(keepEdits ? { title: old.title, artist: old.artist, album: old.album } : {}),
            selected: Boolean(old.selected) && !ni.error,
            edited: keepEdits,
          };
          const mf = [];
          if (!merged.title) mf.push('title');
          if (!merged.artist) mf.push('artist');
          if (!merged.album) mf.push('album');
          merged.missingFields = merged.error ? [] : mf;
          if (!keepEdits && (old.title !== ni.title || old.artist !== ni.artist || old.album !== ni.album || old.durationMs !== ni.durationMs || old.size !== ni.size)) updated += 1;
          nextItems.push(merged);
        } else {
          nextItems.push({ ...ni, selected: !ni.error });
          added += 1;
        }
        prevMap.delete(ni.key);
      }
      removed = prevMap.size;
      setItems(nextItems);
      setResults((prevR) => {
        const keys = new Set(nextItems.map((i) => i.key));
        const nextR = {};
        for (const [k, v] of Object.entries(prevR)) if (keys.has(k)) nextR[k] = v;
        return nextR;
      });
      if (res.errors && res.errors.length) toast('部分来源无法访问', 'error', res.errors.slice(0, 2).join('；'));
      const parts = [];
      if (added) parts.push(`新增 ${added} 首`);
      if (removed) parts.push(`移除 ${removed} 首`);
      if (updated) parts.push(`更新 ${updated} 首`);
      toast(parts.length ? `刷新完成：${parts.join('，')}` : '刷新完成：列表没有变化', 'success');
      const missing = nextItems.filter((it) => !it.error && Array.isArray(it.missingFields) && it.missingFields.length > 0);
      if (missing.length) {
        setMetaFillTargets(missing.map((it) => ({
          id: it.key, kind: 'ncm', sourcePath: it.sourcePath, path: it.sourcePath,
          fileName: it.fileName, title: it.title, artist: it.artist, album: it.album,
          durationMs: it.durationMs, missingFields: it.missingFields || [],
        })));
      }
    } catch (err) {
      toast(err.message || '刷新列表失败', 'error');
    } finally {
      scanningRef.current = false;
      setScanning(false);
    }
  }, [toast]);
  const handleClear = useCallback(() => {
    if (queueRef.current && queueRef.current.status === 'running') return;
    setItems([]);
    setSources([]);
    setResults({});
    setQueueState(null);
    prevQueue.current = { status: 'idle', jobId: null };
  }, []);

  const handleMetaFillApplied = useCallback(async ({ ncmEdits }) => {
    if (!Array.isArray(ncmEdits) || !ncmEdits.length) return;
    const byKey = new Map(ncmEdits.map((e) => [String(e.key), e]));
    setItems((prev) => prev.map((it) => {
      const e = byKey.get(String(it.key));
      if (!e) return it;
      return { ...it, title: e.title, artist: e.artist, album: e.album, missingFields: [], edited: true };
    }));
  }, []);

  const handleOpenOutput = useCallback(async (filePath) => {
    try { await window.omni.shell.showItemInFolder(filePath); }
    catch (err) { toast(err.message || '无法打开文件位置', 'error'); }
  }, [toast]);
  const handleOpenDownloadDir = useCallback(async () => {
    try {
      const dir = (settings && settings.downloadDir) || (downloadRef.current ? '' : '');
      if (!dir) { toast('下载目录还没有设置', 'info'); return; }
      await window.omni.shell.openPath(dir);
    } catch (err) { toast(err.message || '无法打开下载目录', 'error'); }
  }, [settings, toast]);

  const handleRetryEntry = useCallback(async (entry) => {
    if (!entry || !entry.sourcePath) return;
    setPage('convert');
    await addPaths([entry.sourcePath]);
  }, [addPaths]);

  const handleClearHistory = useCallback(async () => {
    await window.omni.history.clear();
    setHistory([]);
  }, []);

  const handleResetSettings = useCallback(async () => {
    const next = await window.omni.settings.reset();
    setSettings(next);
    return next;
  }, []);

  const handlePlay = useCallback((track) => {
    if (!track || !track.path) return;
    if (playerTrack && playerTrack.path === track.path) {
      if (playerRef.current) playerRef.current.toggle();
    } else {
      setPlayerTrack({
        path: track.path,
        title: track.title || '未知歌曲',
        artist: track.artist || '未知歌手',
        cover: track.cover || '',
        durationMs: track.durationMs || 0,
      });
    }
  }, [playerTrack]);
  const playerBridge = useRef({ onPlay: handlePlay, currentPath: '', playing: false });
  playerBridge.current.onPlay = handlePlay;
  playerBridge.current.currentPath = playerTrack ? playerTrack.path : '';
  playerBridge.current.playing = playerPlaying;
  const onPlayingChange = useCallback((v) => setPlayerPlaying(Boolean(v)), []);
  const handleClosePlayer = useCallback(() => { setPlayerTrack(null); setPlayerPlaying(false); }, []);

  const playerProp = {
    onPlay: (track) => playerBridge.current.onPlay(track),
    currentPath: playerTrack ? playerTrack.path : '',
    playing: playerPlaying,
  };

  if (!settings) {
    return (
      <div className="app boot-screen">
        <Background />
      <div className="boot-loader"><LoaderCircle size={26} className="spin" /><span>正在准备万能格式转换至尊王…</span></div>
      </div>
    );
  }

  const pageTitle = PAGE_TITLES[page] || '';

  return (
    <div className={cx('app', dragging && 'is-dragging', !settings.animatedBackground && 'no-motion', playerTrack && 'has-player')} data-theme={settings.theme || 'light-glass'}>
      <Background />
      <TitleBar pageTitle={pageTitle} />
      <div className="app-body">
        <Sidebar
          page={page}
          onNavigate={setPage}
          version={appInfo?.version}
          converting={queueState?.status === 'running'}
          downloading={downloadState?.status === 'running'}
          libraryBusy={library?.status === 'scanning'}
        />
        <main className="main-area">
          {page === 'convert' ? (
            <ConverterPage
              items={items}
              results={results}
              queueState={queueState}
              settings={settings}
              updateSettings={updateSettings}
              scanning={scanning}
              scanProgress={scanProgress}
              player={playerProp}
              toast={toast}
              onAddFiles={handleAddFiles}
              onAddFolders={handleAddFolders}
              onClear={handleClear}
              onRemoveItem={handleRemoveItem}
              onOpenOutput={handleOpenOutput}
              onSelectItem={handleSelectItem}
              onSelectAll={handleSelectAll}
              onSelectMany={handleSelectMany}
              onUpdateItem={handleUpdateItem}
              onTagged={handleTagged}
              onRefresh={handleRefreshList}
              onAddPaths={addPaths}
              onOpenMediaTool={openMediaTool}
              autoConvertSeed={autoConvertSeed}
              onAutoConvertStarted={() => setAutoConvertSeed(null)}
            />
          ) : null}
          {page === 'netease' ? (
            <NetEasePage
              settings={settings}
              updateSettings={updateSettings}
              toast={toast}
              player={playerProp}
              downloadState={downloadState}
              onOpenOutput={handleOpenOutput}
              onOpenDir={handleOpenDownloadDir}
              library={library}
            />
          ) : null}
          {page === 'library' ? (
            <LibraryPage
              library={library}
              libraryProgress={libraryProgress}
              settings={settings}
              updateSettings={updateSettings}
              appInfo={appInfo}
              player={playerProp}
              toast={toast}
              onOpenOutput={handleOpenOutput}
              onNavigate={setPage}
              onRefreshSources={handleRefreshList}
              busy={queueState?.status === 'running' || downloadState?.status === 'running'}
            />
          ) : null}
          {page === 'history' ? (
            <HistoryPage
              history={history}
              loading={historyLoading}
              onClearHistory={handleClearHistory}
              onOpenOutput={handleOpenOutput}
              onPlay={playerProp.onPlay}
              onNavigate={setPage}
              onRetryEntry={handleRetryEntry}
              toast={toast}
            />
          ) : null}
          {page === 'settings' ? (
            <SettingsPage
              settings={settings}
              updateSettings={updateSettings}
              appInfo={appInfo}
              toast={toast}
              onResetSettings={handleResetSettings}
            />
          ) : null}
        </main>
      </div>

      <PlayerBar ref={playerRef} track={playerTrack} onClose={handleClosePlayer} onPlayingChange={onPlayingChange} />
      <Toasts toasts={toasts} onDismiss={dismissToast} />
      <MetadataFillModal
        open={Boolean(metaFillTargets)}
        targets={metaFillTargets || []}
        onClose={() => setMetaFillTargets(null)}
        toast={toast}
        onApplied={handleMetaFillApplied}
      />
      <MediaToolsModal
        open={Boolean(mediaToolRequest)}
        mode={mediaToolRequest?.mode || 'trim'}
        initialPaths={mediaToolRequest?.paths || []}
        requestId={mediaToolRequest?.requestId || 0}
        onClose={() => setMediaToolRequest(null)}
        toast={toast}
      />
      <WatcherPromptModal
        open={watchPaths.length > 0}
        paths={watchPaths}
        busy={watchBusy}
        onClose={dismissWatchPrompt}
        onDismiss={dismissWatchPrompt}
        onConvert={convertWatchFiles}
      />
      {dragging ? <DropOverlay /> : null}
    </div>
  );
}
