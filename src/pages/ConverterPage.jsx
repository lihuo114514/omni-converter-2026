import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight, CheckCircle2, AlertCircle, AlertTriangle, FolderOpen, FolderPlus, Plus, Trash2,
  FileText, ChevronRight, Play, Pause, RefreshCw, X, LoaderCircle, Info, Sparkles, Music2,
  ListMusic, ShieldCheck, FileUp, Upload, SlidersHorizontal, Disc3, Clock3, HardDrive,
  Search, Radar, Scissors, Film,
} from 'lucide-react';
import {
  CheckBox, Switch, Segmented, Select, Stepper, Spinner, ProgressBar, Badge,
} from '../components/controls';
import Cover from '../components/Cover';
import { Modal, ModalHeader } from '../components/Modal';
import DiscoveryModal from '../components/DiscoveryModal';
import {
  cx, formatBytes, formatDuration, formatElapsed, formatFormat, formatTone,
  audioSpecText, stageLabel, statusLabel,
} from '../lib/format';

const CONFLICT_OPTIONS = [
  { value: 'rename', label: '自动改名（推荐）' },
  { value: 'skip', label: '跳过已存在的文件' },
  { value: 'overwrite', label: '覆盖已有文件' },
];
const CONFLICT_HINT = {
  rename: '同名文件会另存为 “歌曲 (1).flac”，不会覆盖任何已有文件。',
  skip: '目标文件已存在时保留旧文件并跳过这首，不记为失败。',
  overwrite: '同名文件将被新转换的结果直接替换，请谨慎使用。',
};
const LYRICS_OPTIONS = [
  { value: 'copy', label: '复制到音频旁（推荐）' },
  { value: 'embed', label: '内嵌到音频标签' },
  { value: 'both', label: '复制并内嵌' },
  { value: 'off', label: '不处理歌词' },
];
const LYRICS_HINT = {
  copy: '把同名的 .lrc 复制到输出目录，和 FLAC / MP3 放在一起。',
  embed: '把 .lrc 原文写入音频标签，单文件也能带着歌词。',
  both: '既生成同名 .lrc，也把歌词写入音频标签。',
  off: '只处理 NCM 音频，不读取或复制歌词。',
};

function baseName(p) {
  return String(p || '').split(/[\\/]/).pop() || '';
}

function startPayloadFor(items) {
  return items.map((it) => ({
    key: it.key,
    sourcePath: it.sourcePath,
    title: it.title,
    artist: it.artist,
    format: it.format,
    overrides: { title: it.title, artist: it.artist, album: it.album },
  }));
}

function EmptyHero({ onAddFiles, onAddFolders, onDiscover, scanning, scanProgress, busy }) {
  const pct = scanProgress && scanProgress.total ? Math.round((scanProgress.done / scanProgress.total) * 100) : 0;
  return (
    <div className="empty-hero glass">
      <div className="hero-orb">
        <span className="hero-orb-ring ring-1" />
        <span className="hero-orb-ring ring-2" />
        <span className="hero-orb-ring ring-3" />
        <span className="hero-orb-core"><ArrowLeftRight size={34} strokeWidth={1.9} /></span>
        <span className="hero-float float-a"><Music2 size={17} /></span>
        <span className="hero-float float-b"><FileText size={15} /></span>
        <span className="hero-float float-c"><Sparkles size={15} /></span>
      </div>
      <h2 className="hero-title">拖入 NCM，还原好音乐</h2>
      <p className="hero-desc">
        把 <strong>.ncm</strong> 文件或整个音乐文件夹拖到这里。<br />
        自动识别歌名、歌手、封面与歌词，想转哪首就勾哪首。
      </p>
      <div className="hero-actions">
        <button type="button" className="btn btn-primary btn-lg" onClick={onAddFolders} disabled={scanning || busy}>
          <FolderOpen size={18} /> 选择音乐文件夹
        </button>
        <button type="button" className="btn btn-soft btn-lg" onClick={onAddFiles} disabled={scanning || busy}>
          <FileUp size={18} /> 选择 NCM 文件
        </button>
        <button type="button" className="btn btn-soft btn-lg" onClick={onDiscover} disabled={scanning || busy}>
          <Radar size={18} /> 一键检索音乐
        </button>
      </div>
      <div className="hero-features">
        <span><i className="feature-ico f1"><ArrowLeftRight size={14} /></i>原格式直出 · 不重编码</span>
        <span><i className="feature-ico f2"><ShieldCheck size={14} /></i>本地解密 · 不上传</span>
        <span><i className="feature-ico f3"><ListMusic size={14} /></i>歌词 · 封面 · 标签全保留</span>
      </div>
      {scanning ? (
        <div className="hero-scanning">
          <Spinner size={17} />
          <div className="hero-scanning-main">
            <div className="hero-scanning-line">
              <span>正在读取歌曲信息</span>
              <span className="hero-scanning-count">{scanProgress?.done || 0} / {scanProgress?.total || '…'}</span>
            </div>
            <ProgressBar value={pct / 100} height={5} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function TrackRow({
  item, result, selected, busy, onSelect, onOpenDetail, onPlay, isCurrent, isPlaying,
}) {
  const st = result && result.status ? result.status : '';
  const running = st === 'working' || st === 'queued';
  const pct = running ? Math.max(0, Math.min(1, Number(result.progress) || 0)) : 0;
  const playable = st === 'success' && result.outputPath && ['flac', 'mp3'].includes(result.format || result.audio?.container || '');
  const subParts = [item.artist || '未知歌手', item.album || '未知专辑'].filter(Boolean);
  let statusText = '';
  if (result) {
    if (st === 'working') statusText = `${stageLabel(result.stage, st)} ${Math.round(pct * 100)}%`;
    else if (st === 'queued') statusText = '等待中';
    else if (st === 'success') statusText = item.key && result.audio ? `已完成 · ${audioSpecText(result.audio)}` : '已完成';
    else if (st === 'failed') statusText = '失败';
    else if (st === 'skipped') statusText = '已跳过';
    else if (st === 'cancelled') statusText = '已取消';
  }
  return (
    <div
      className={cx('track-row', selected && 'is-selected', running && 'is-running', st === 'success' && 'is-success', st === 'failed' && 'is-failed', item.error && 'is-invalid')}
      onClick={() => onOpenDetail(item.key)}
      role="row"
    >
      <div className="col-check" role="cell">
        <CheckBox
          checked={selected}
          onChange={(v) => onSelect(item.key, v)}
          disabled={busy || Boolean(item.error)}
          ariaLabel={`选择 ${item.title}`}
        />
      </div>
      <div className="col-main" role="cell">
        <Cover src={item.coverPath} size={44} radius={12} />
        <div className="track-copy">
          <div className="track-title-line">
            <span className="track-title" title={item.title}>{item.title || item.fileName}</span>
            {item.error ? <span className="track-flag is-error">无法识别</span> : null}
            {st === 'failed' ? <span className="track-flag is-error">失败</span> : null}
            {st === 'success' ? <CheckCircle2 size={15} className="track-ok" aria-label="已完成" /> : null}
          </div>
          <div className="track-sub" title={subParts.join(' · ')}>{subParts.join(' · ')}</div>
          {running ? (
            <div className="track-inline-progress"><span style={{ width: `${Math.round(pct * 100)}%` }} /></div>
          ) : null}
        </div>
      </div>
      <div className="col-format" role="cell">
        {item.error ? <span className="format-pill tone-unknown">?</span> : (
          <span className={`format-pill tone-${formatTone(item.format)}`}>{formatFormat(item.format)}</span>
        )}
      </div>
      <div className="col-duration col-optional" role="cell">{formatDuration(item.durationMs)}</div>
      <div className="col-size col-optional" role="cell">{formatBytes(item.size)}</div>
      <div className="col-lyrics" role="cell" title={item.hasLyric ? '同目录有 .lrc 歌词' : '没有同名歌词'}>
        <FileText size={15} className={item.hasLyric ? 'has-lyric' : 'no-lyric'} />
      </div>
      <div className="col-action" role="cell">
        {playable ? (
          <button
            type="button"
            className={cx('row-play', isCurrent && 'is-current')}
            onClick={(e) => { e.stopPropagation(); onPlay(item, result); }}
            aria-label={isCurrent && isPlaying ? '暂停试听' : '播放试听'}
            title={isCurrent && isPlaying ? '暂停试听' : '播放试听'}
          >
            {isCurrent && isPlaying ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
          </button>
        ) : (
          <ChevronRight size={16} className="row-chevron" />
        )}
        {statusText && !running ? <span className="sr-only">{statusText}</span> : null}
      </div>
      {running ? <span className="row-progress" style={{ width: `${Math.round(pct * 100)}%` }} /> : null}
      {(st === 'failed' || st === 'skipped' || st === 'cancelled') ? <span className="row-state-mark" aria-hidden="true" /> : null}
    </div>
  );
}

function JobStrip({ queueState, onCancel, onOpenOutput, onRetryFailed, items, busy }) {
  if (!queueState || queueState.status === 'idle') return null;
  const running = queueState.status === 'running';
  const pct = Math.round((queueState.progress || 0) * 100);
  const doneCount = (queueState.completed || 0) + (queueState.failed || 0) + (queueState.skipped || 0) + (queueState.cancelled || 0);
  if (running) {
    const activeNow = Object.values(queueState.items || {}).filter((x) => x.status === 'working').length;
    return (
      <div className="job-strip is-running" role="status">
        <div className="job-strip-icon"><Spinner size={18} /></div>
        <div className="job-strip-main">
          <div className="job-strip-line">
            <span className="job-strip-title">{queueState.cancelling ? '正在取消…' : '正在转换'}</span>
            <span className="job-strip-meta">{doneCount} / {queueState.total} 首 · {pct}%</span>
          </div>
          <ProgressBar value={queueState.progress || 0} height={6} />
        </div>
        <button
          type="button"
          className="btn btn-ghost-danger btn-sm"
          disabled={queueState.cancelling}
          onClick={() => onCancel(queueState.jobId)}
        >
          <X size={14} /> 取消转换
        </button>
      </div>
    );
  }
  const success = queueState.completed || 0;
  const failed = queueState.failed || 0;
  const skipped = queueState.skipped || 0;
  const cancelled = queueState.cancelled || 0;
  const allOk = failed === 0 && cancelled === 0;
  return (
    <div className={cx('job-strip', 'is-done', allOk ? 'is-good' : 'has-issues')} role="status">
      <div className="job-strip-icon">
        {allOk ? <CheckCircle2 size={19} /> : <AlertCircle size={19} />}
      </div>
      <div className="job-strip-main">
        <div className="job-strip-line">
          <span className="job-strip-title">{queueState.status === 'cancelled' ? '转换已取消' : (failed === 0 ? '转换完成' : '转换完成，部分歌曲需要处理')}</span>
          <span className="job-strip-meta">{formatElapsed((queueState.finishedAt || Date.now()) - (queueState.startedAt || Date.now()))}</span>
        </div>
        <div className="job-strip-counts">
          <span className="count-ok">成功 {success}</span>
          {failed ? <span className="count-fail">失败 {failed}</span> : null}
          {skipped ? <span className="count-skip">跳过 {skipped}</span> : null}
          {cancelled ? <span className="count-cancel">取消 {cancelled}</span> : null}
        </div>
      </div>
      {success > 0 ? (
        <button type="button" className="btn btn-soft btn-sm" onClick={onOpenOutput}>
          <FolderOpen size={14} /> 打开输出位置
        </button>
      ) : null}
      {failed > 0 ? (
        <button type="button" className="btn btn-primary btn-sm" onClick={onRetryFailed} disabled={busy}>
          <RefreshCw size={14} /> 重试失败（{failed}）
        </button>
      ) : null}
    </div>
  );
}

function SettingsPanel({
  settings, updateSettings, busy, scanning, selectedCount, validCount, onStart, onCancel, queueState,
  onPickDirectory,
}) {
  const running = queueState?.status === 'running';
  const disabled = Boolean(busy);
  const custom = settings.outputDirMode === 'custom';
  return (
    <aside className="glass settings-panel">
      <div className="panel-title"><span className="panel-title-icon"><SlidersHorizontal size={16} /></span>转换设置</div>
      <div className="settings-scroll">
        <div className="setting-block">
          <div className="setting-label">输出位置</div>
          <Segmented
            options={[{ value: 'source', label: '原目录' }, { value: 'custom', label: '自定义' }]}
            value={settings.outputDirMode}
            disabled={disabled}
            onChange={(v) => updateSettings({ outputDirMode: v })}
          />
          {custom ? (
            <button type="button" className="path-picker" disabled={disabled} onClick={onPickDirectory} title={settings.customOutputDir || '选择自定义输出目录'}>
              <FolderOpen size={14} />
              <span className={settings.customOutputDir ? '' : 'path-placeholder'}>{settings.customOutputDir || '点击选择文件夹…'}</span>
            </button>
          ) : (
            <div className="setting-hint">每首歌的 FLAC / MP3 会保存在原 NCM 旁边。</div>
          )}
        </div>

        <div className={cx('switch-row', !settings.keepOriginal && 'is-warning')}>
          <div className="switch-row-copy">
            <div className="setting-label no-margin">保留原 NCM 文件</div>
            <div className="setting-hint">
              {settings.keepOriginal
                ? '只新增可播放的音频，原文件原封不动。'
                : '转换成功后，把原 NCM 移入系统回收站（可恢复）。'}
            </div>
          </div>
          <Switch
            checked={settings.keepOriginal}
            onChange={(v) => updateSettings({ keepOriginal: v })}
            ariaLabel="保留原 NCM 文件"
            disabled={disabled}
          />
        </div>

        <div className="setting-block">
          <div className="setting-label">同名文件</div>
          <Select
            value={settings.conflictPolicy}
            options={CONFLICT_OPTIONS}
            disabled={disabled}
            onChange={(v) => updateSettings({ conflictPolicy: v })}
            ariaLabel="同名文件处理方式"
          />
          <div className="setting-hint">{CONFLICT_HINT[settings.conflictPolicy]}</div>
        </div>

        <div className="setting-block">
          <div className="setting-label">歌词 .lrc</div>
          <Select
            value={settings.lyricsMode}
            options={LYRICS_OPTIONS}
            disabled={disabled}
            onChange={(v) => updateSettings({ lyricsMode: v })}
            ariaLabel="歌词处理方式"
          />
          <div className="setting-hint">{LYRICS_HINT[settings.lyricsMode]}</div>
        </div>

        <div className="setting-inline">
          <div>
            <div className="setting-label no-margin">并行转换</div>
            <div className="setting-hint">同时处理的歌曲数量</div>
          </div>
          <Stepper
            value={settings.concurrency}
            min={1}
            max={8}
            disabled={disabled}
            onChange={(v) => updateSettings({ concurrency: v })}
            suffix=" 路"
          />
        </div>
      </div>

      <div className="settings-footer">
        <button
          type="button"
          className={cx('btn btn-primary btn-block btn-start', running && 'is-busy')}
          disabled={busy || scanning || selectedCount === 0}
          onClick={onStart}
          title={selectedCount === 0 ? '请先勾选要转换的歌曲' : undefined}
        >
          {running ? <Spinner size={17} /> : <Sparkles size={17} />}
          {running ? '正在转换所选歌曲…' : `开始转换 · ${selectedCount} 首`}
        </button>
        {selectedCount === 0 && validCount > 0 && !running ? (
          <div className="settings-footer-hint">在上方勾选想转换的歌曲吧</div>
        ) : null}
        {running ? (
          <button type="button" className="btn btn-ghost-danger btn-block btn-sm" onClick={onCancel} disabled={queueState.cancelling}>
            <X size={14} /> {queueState.cancelling ? '正在取消…' : '取消当前任务'}
          </button>
        ) : null}
      </div>
    </aside>
  );
}

function SongDetailModal({
  open, item, result, busy, busyGlobal, onClose, onSaveDraft, onSaveTags, onRemove, onPlay,
}) {
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [album, setAlbum] = useState('');
  const [saving, setSaving] = useState(false);
  const [lyrics, setLyrics] = useState(null);
  const [lyricsError, setLyricsError] = useState('');
  const [showLyrics, setShowLyrics] = useState(false);

  useEffect(() => {
    if (!open || !item) return;
    setTitle(item.title || '');
    setArtist(item.artist || '');
    setAlbum(item.album || '');
    setShowLyrics(false);
    setLyrics(null);
    setLyricsError('');
    if (item.hasLyric) {
      let alive = true;
      window.omni.files.readLyrics(item.sourcePath).then((r) => {
        if (alive) setLyrics(r);
      }).catch((err) => { if (alive) setLyricsError(err.message); });
      return () => { alive = false; };
    }
    return undefined;
  }, [open, item && item.key]);

  if (!open || !item) return null;
  const st = result && result.status;
  const outputReady = st === 'success' && result.outputPath && ['flac', 'mp3'].includes(result.format || result.audio?.container || '');
  const editable = !item.error;
  const playable = outputReady;
  const displayFormat = outputReady ? (result.format || result.audio?.container) : item.format;
  const duration = (result && result.audio && result.audio.durationMs) || item.durationMs;
  const canEdit = editable && !busyGlobal;

  async function handleSave(e) {
    if (e) e.preventDefault();
    if (!canEdit || saving) return;
    setSaving(true);
    try {
      if (outputReady) await onSaveTags({ title: title.trim(), artist: artist.trim(), album: album.trim() });
      else await onSaveDraft({ title: title.trim(), artist: artist.trim(), album: album.trim() });
    } finally { setSaving(false); }
  }

  let statusText = '';
  if (st === 'success') statusText = '标签已写入音频';
  if (st === 'working') statusText = stageLabel(result.stage, st) + ` ${Math.round((result.progress || 0) * 100)}%`;
  if (st === 'queued') statusText = '排队等待转换';
  if (st === 'failed') statusText = '转换失败';
  if (st === 'cancelled') statusText = '转换已取消';
  if (st === 'skipped') statusText = '已跳过';

  return (
    <Modal open={open} onClose={onClose} width={760} className="detail-modal" labelledBy="detail-title">
      <ModalHeader
        icon={Disc3}
        id="detail-title"
        title="歌曲信息"
        subtitle="查看封面与标签；修改后的信息会写入转换输出的音频文件。"
        onClose={onClose}
      />
      <form onSubmit={handleSave} className="detail-body">
        <div className="detail-left">
          <div className="detail-cover-wrap">
            <Cover src={item.coverPath} size={214} radius={24} className="detail-cover" />
            <span className={`detail-format tone-${formatTone(displayFormat)}`}>{formatFormat(displayFormat)}</span>
          </div>
          <div className="detail-facts">
            <div className="detail-fact"><Clock3 size={13} /><span>{formatDuration(duration)}</span></div>
            <div className="detail-fact"><HardDrive size={13} /><span>{formatBytes((result && result.audio && result.audio.fileSize) || item.size)}</span></div>
          </div>
          <div className="detail-file path-ellipsis" title={item.sourcePath}>
            <FolderOpen size={13} /><span>{item.sourcePath}</span>
          </div>
          {item.hasLyric ? (
            <button type="button" className="lyrics-toggle" onClick={() => setShowLyrics((v) => !v)}>
              <FileText size={14} /> {item.hasLyric ? (result?.lyricPath === 'embedded' ? '已内嵌歌词' : '同目录有 .lrc 歌词') : '没有歌词'} 
              <ChevronRight size={14} className={showLyrics ? 'rot90' : ''} />
            </button>
          ) : <div className="detail-nolrc">同目录没有找到同名 .lrc 歌词</div>}
        </div>

        <div className="detail-right">
          {statusText ? (
            <div className={cx('detail-status', `detail-status-${st}`)}>
              {st === 'working' || st === 'queued' ? <Spinner size={14} /> : st === 'success' ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
              <span>{statusText}</span>
              {st === 'success' && result.audio ? <span className="detail-status-spec">{audioSpecText(result.audio)}</span> : null}
            </div>
          ) : null}
          {item.error ? (
            <div className="detail-error"><AlertTriangle size={16} /><div><strong>这个文件无法识别</strong><div>{item.error}</div></div></div>
          ) : null}
          {st === 'failed' ? (
            <div className="detail-error"><AlertTriangle size={16} /><div><strong>转换没有完成</strong><div>{result.error || '未知错误'}</div></div></div>
          ) : null}
          {result && result.warning ? (
            <div className="detail-warning"><Info size={15} /><span>{result.warning}</span></div>
          ) : null}
          {item.warnings && item.warnings.length ? (
            <div className="detail-warning"><Info size={15} /><span>{item.warnings.join('；')}</span></div>
          ) : null}

          <label className="field">
            <span className="field-label">歌名</span>
            <input
              className="text-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="歌曲名称"
              maxLength={300}
              disabled={!canEdit}
            />
          </label>
          <div className="field-two">
            <label className="field">
              <span className="field-label">歌手</span>
              <input
                className="text-input"
                value={artist}
                onChange={(e) => setArtist(e.target.value)}
                placeholder="歌手名称"
                maxLength={300}
                disabled={!canEdit}
              />
            </label>
            <label className="field">
              <span className="field-label">专辑</span>
              <input
                className="text-input"
                value={album}
                onChange={(e) => setAlbum(e.target.value)}
                placeholder="专辑名称"
                maxLength={300}
                disabled={!canEdit}
              />
            </label>
          </div>
          <div className="detail-edit-hint">
            {outputReady
              ? '保存后将直接更新这份输出文件的音频标签（不改文件名，也不影响原 NCM）。'
              : '这里修改的是转换时写入输出文件的标签，不会改动加密的 NCM 源文件。'}
            {busyGlobal ? ' 当前有任务正在运行，完成或取消后再编辑。' : ''}
          </div>

          {showLyrics ? (
            <div className="lyrics-preview">
              {lyricsError ? <div className="lyrics-error">{lyricsError}</div> : !lyrics ? (
                <div className="lyrics-loading"><Spinner size={14} /> 读取歌词中…</div>
              ) : lyrics.text ? (
                <pre>{lyrics.text}</pre>
              ) : <div className="lyrics-error">歌词文件是空的</div>}
            </div>
          ) : null}
        </div>
      </form>
      <div className="detail-footer">
        <div className="detail-footer-left">
          {playable ? (
            <button type="button" className="btn btn-soft btn-sm" onClick={() => { onPlay(item, result); onClose(); }}>
              <Play size={14} fill="currentColor" /> 播放试听
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-ghost-danger btn-sm"
            disabled={busyGlobal}
            onClick={() => { onRemove(item.key); onClose(); }}
          >
            <Trash2 size={14} /> 移出列表
          </button>
        </div>
        <div className="detail-footer-right">
          <button type="button" className="btn btn-soft" onClick={onClose}>关闭</button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canEdit || saving || !(title.trim() || artist.trim() || album.trim())}
            onClick={handleSave}
          >
            {saving ? <Spinner size={15} /> : null}
            {outputReady ? '保存标签' : '保存修改'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export default function ConverterPage({
  items, results, queueState, settings, updateSettings, scanning, scanProgress,
  player, toast, onAddFiles, onAddFolders, onClear, onRemoveItem, onOpenOutput,
  onSelectItem, onSelectAll, onSelectMany, onUpdateItem, onTagged, onRefresh, onAddPaths, onOpenMediaTool,
  autoConvertSeed, onAutoConvertStarted,
}) {
  const [detailKey, setDetailKey] = useState(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [discoverOpen, setDiscoverOpen] = useState(false);
  const busy = queueState?.status === 'running';
  const validItems = useMemo(() => items.filter((it) => !it.error), [items]);
  const selectedItems = useMemo(() => validItems.filter((it) => it.selected), [validItems]);
  const selectedCount = selectedItems.length;
  const invalidCount = items.length - validItems.length;
  const normalizedQuery = query.trim().toLowerCase();
  const filteredItems = useMemo(() => {
    if (!normalizedQuery) return items;
    return items.filter((it) => `${it.title || ''} ${it.artist || ''} ${it.album || ''} ${it.fileName || ''} ${it.sourcePath || ''}`.toLowerCase().includes(normalizedQuery));
  }, [items, normalizedQuery]);
  const visibleValid = useMemo(() => filteredItems.filter((it) => !it.error), [filteredItems]);
  const visibleSelectedCount = visibleValid.filter((it) => it.selected).length;
  const allVisibleSelected = visibleValid.length > 0 && visibleSelectedCount === visibleValid.length;
  const someVisibleSelected = visibleSelectedCount > 0 && !allVisibleSelected;
  const detailItem = detailKey ? items.find((it) => it.key === detailKey) : null;
  const detailResult = detailKey ? results[detailKey] : null;

  useEffect(() => {
    if (!detailOpen) return;
    if (!items.some((it) => it.key === detailKey)) { setDetailOpen(false); setDetailKey(null); }
  }, [items, detailKey, detailOpen]);

  useEffect(() => {
    if (!autoConvertSeed || !Array.isArray(autoConvertSeed.items) || !autoConvertSeed.items.length) return;
    if (busy || scanning) return;
    (async () => {
      try {
        await window.omni.convert.start(startPayloadFor(autoConvertSeed.items));
      } catch (err) {
        toast(err.message || '无法开始转换新文件', 'error');
      } finally {
        if (onAutoConvertStarted) onAutoConvertStarted();
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoConvertSeed, busy, scanning]);

  useEffect(() => {
    if (items.length === 0 && !scanning && query) setQuery('');
  }, [items.length, scanning, query]);

  async function handleDiscoveryConfirm({ ncmPaths, selectedCount: pickedCount }) {
    if (ncmPaths && ncmPaths.length) {
      await onAddPaths(ncmPaths);
    } else {
      toast(`已把 ${pickedCount} 首歌曲加入本地曲库，可在「歌曲管理」中查看`, 'success');
    }
  }

  async function handleSaveDraft(fields) {
    try {
      await onUpdateItem(detailKey, fields);
      toast('已保存修改，转换时会写入音频标签', 'success');
    } catch (err) {
      toast(err.message || '保存失败', 'error');
    }
  }

  async function handleSaveTags(fields) {
    if (!detailResult || !detailResult.outputPath) throw new Error('还没有可写入的输出文件');
    try {
      const res = await window.omni.tags.update({ filePath: detailResult.outputPath, ...fields });
      await onTagged(detailKey, fields, res);
      toast('标签已写入音频文件', 'success');
    } catch (err) {
      toast(err.message || '标签写入失败', 'error');
    }
  }

  async function handleStart() {
    if (busy || selectedItems.length === 0) return;
    try {
      await window.omni.convert.start(startPayloadFor(selectedItems));
    } catch (err) {
      toast(err.message || '无法开始转换', 'error');
    }
  }

  async function handleRetryFailed() {
    if (!queueState || busy) return;
    const failed = Object.values(queueState.items || {}).filter((x) => x.status === 'failed');
    const candidates = failed.map((res) => items.find((it) => it.key === res.key)).filter(Boolean);
    if (!candidates.length) { toast('没有可以重试的失败歌曲', 'info'); return; }
    try { await window.omni.convert.start(startPayloadFor(candidates)); }
    catch (err) { toast(err.message || '重试失败', 'error'); }
  }

  async function handleCancel() {
    if (!queueState) return;
    try { await window.omni.convert.cancel(queueState.jobId); } catch (err) { toast(err.message || '取消失败', 'error'); }
  }

  async function handlePickOutputDir() {
    try {
      const dir = await window.omni.dialog.pickDirectory();
      if (dir) await updateSettings({ customOutputDir: dir, outputDirMode: 'custom' });
    } catch (err) { toast(err.message || '选择目录失败', 'error'); }
  }

  function handlePlay(item, result) {
    player.onPlay({
      path: result.outputPath,
      title: (result.meta && result.meta.title) || item.title,
      artist: (result.meta && result.meta.artist) || item.artist,
      cover: item.coverPath,
    });
  }

  const handleOpenOutput = () => {
    const success = Object.values(queueState?.items || {}).find((x) => x.status === 'success' && x.outputPath);
    if (success) onOpenOutput(success.outputPath);
    else toast('没有可打开的输出文件', 'info');
  };

  return (
    <div className="page converter-page">
      <header className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">NCM 解密转换</div>
          <h1>把加密 NCM，还原成好音乐</h1>
          <p>保留 FLAC / MP3 原始音频流，不重新编码；歌名、封面和歌词自动整理好。</p>
        </div>
        <div className="page-head-actions">
          <button type="button" className="btn btn-soft btn-sm" onClick={() => onOpenMediaTool && onOpenMediaTool('trim')} disabled={busy || scanning} title="剪切一段音频，导出为 MP3 / FLAC / WAV 等">
            <Scissors size={15} /> 音频剪切
          </button>
          <button type="button" className="btn btn-soft btn-sm" onClick={() => onOpenMediaTool && onOpenMediaTool('video')} disabled={busy || scanning} title="从视频提取音频，可先剪切片段">
            <Film size={15} /> 视频转音频
          </button>
          {items.length > 0 ? (
            <>
            <button type="button" className="btn btn-soft btn-sm btn-discover" onClick={() => setDiscoverOpen(true)} disabled={busy || scanning}>
              <Radar size={15} /> 一键检索音乐
            </button>
            <button type="button" className="btn btn-soft btn-sm" onClick={onRefresh} disabled={busy || scanning}>
              <RefreshCw size={15} /> 刷新
            </button>
            <button type="button" className="btn btn-soft btn-sm" onClick={onAddFiles} disabled={busy || scanning}>
              <Plus size={15} /> 添加文件
            </button>
            <button type="button" className="btn btn-soft btn-sm" onClick={onAddFolders} disabled={busy || scanning}>
              <FolderPlus size={15} /> 添加文件夹
            </button>
            </>
          ) : null}
        </div>
      </header>

      {items.length === 0 ? (
        <EmptyHero onAddFiles={onAddFiles} onAddFolders={onAddFolders} onDiscover={() => setDiscoverOpen(true)} scanning={scanning} scanProgress={scanProgress} busy={busy} />
      ) : (
        <div className="converter-grid">
          <section className="glass track-panel">
            <div className="track-toolbar">
              <div className="bulk-select">
                <CheckBox
                  checked={allVisibleSelected}
                  indeterminate={someVisibleSelected}
                  onChange={(v) => onSelectMany(visibleValid.map((it) => it.key), v)}
                  disabled={busy || visibleValid.length === 0}
                  ariaLabel="全选可转换歌曲"
                />
                <span className="bulk-count">已选 <strong>{selectedCount}</strong> / {validItems.length} 首</span>
                {normalizedQuery ? <span className="bulk-filter-count">显示 {filteredItems.length} 首</span> : null}
                {invalidCount > 0 ? <span className="bulk-invalid" title="这些文件没有有效的 NCM 头，无法转换"><AlertTriangle size={13} /> {invalidCount} 个无法识别</span> : null}
              </div>
              <div className="track-search">
                <Search size={14} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索歌名、歌手、专辑或文件名…"
                  aria-label="本地搜索转换列表"
                  spellCheck={false}
                />
                {query ? <button type="button" onClick={() => setQuery('')} aria-label="清空搜索"><X size={13} /></button> : null}
              </div>
              <div className="track-toolbar-right">
                <span className="toolbar-total">{normalizedQuery ? `${filteredItems.length} / ${items.length} 首` : `共 ${items.length} 首`}</span>
                <button type="button" className="btn btn-ghost btn-xs" onClick={onClear} disabled={busy || scanning}>
                  <Trash2 size={13} /> 清空列表
                </button>
              </div>
            </div>
            <JobStrip
              queueState={queueState}
              items={items}
              busy={busy}
              onCancel={handleCancel}
              onOpenOutput={handleOpenOutput}
              onRetryFailed={handleRetryFailed}
            />
            <div className="track-table-head" role="row">
              <span />
              <span>歌曲</span>
              <span>格式</span>
              <span className="col-optional">时长</span>
              <span className="col-optional">大小</span>
              <span>词</span>
              <span />
            </div>
            <div className="track-list" role="rowgroup">
              {filteredItems.map((item) => (
                <TrackRow
                  key={item.key}
                  item={item}
                  result={results[item.key]}
                  selected={Boolean(item.selected)}
                  busy={busy || scanning}
                  onSelect={onSelectItem}
                  onOpenDetail={(key) => { setDetailKey(key); setDetailOpen(true); }}
                  onPlay={handlePlay}
                  isCurrent={Boolean(player.currentPath && results[item.key]?.outputPath === player.currentPath)}
                  isPlaying={player.playing}
                />
              ))}
              {filteredItems.length === 0 && normalizedQuery ? (
                <div className="track-list-empty">
                  <Search size={22} />
                  <span>没有找到匹配 “{query}” 的歌曲</span>
                  <button type="button" className="btn btn-soft btn-xs" onClick={() => setQuery('')}>清空搜索</button>
                </div>
              ) : null}
              {scanning ? (
                <div className="scan-inline"><Spinner size={15} /> 正在继续扫描文件夹… {scanProgress?.current ? `(${scanProgress.current})` : ''}</div>
              ) : null}
            </div>
          </section>
          <SettingsPanel
            settings={settings}
            updateSettings={updateSettings}
            busy={busy}
            scanning={scanning}
            selectedCount={selectedCount}
            validCount={validItems.length}
            onStart={handleStart}
            onCancel={handleCancel}
            queueState={queueState}
            onPickDirectory={handlePickOutputDir}
          />
        </div>
      )}

      <SongDetailModal
        open={detailOpen && Boolean(detailItem)}
        item={detailItem}
        result={detailResult}
        busyGlobal={busy}
        onClose={() => { setDetailOpen(false); }}
        onSaveDraft={handleSaveDraft}
        onSaveTags={handleSaveTags}
        onRemove={(key) => { onRemoveItem(key); setDetailOpen(false); }}
        onPlay={(item, result) => handlePlay(item, result)}
      />
      <DiscoveryModal
        open={discoverOpen}
        onClose={() => setDiscoverOpen(false)}
        minDurationSec={settings.minMusicDurationSec || 60}
        onConfirm={handleDiscoveryConfirm}
        toast={toast}
      />
    </div>
  );
}
