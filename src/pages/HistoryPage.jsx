import { useMemo, useState } from 'react';
import {
  History as HistoryIcon, ArrowLeftRight, CloudDownload, CheckCircle2, AlertCircle, AlertTriangle,
  FolderOpen, Play, PlayCircle, Search, Trash2, RotateCcw, HardDrive, XCircle, RefreshCw, Clock3,
} from 'lucide-react';
import { Select, Spinner, Badge } from '../components/controls';
import { ConfirmDialog } from '../components/Modal';
import {
  cx, formatBytes, formatElapsed, formatDateTime, formatFormat, formatTone,
} from '../lib/format';

const STATUS_TONE = {
  success: 'green', failed: 'red', skipped: 'amber', cancelled: 'neutral',
};
const STATUS_TEXT = {
  success: '成功', failed: '失败', skipped: '已跳过', cancelled: '已取消',
};

export default function HistoryPage({
  history, loading, onClearHistory, onOpenOutput, onPlay, onNavigate, onRetryEntry, toast,
}) {
  const [actionFilter, setActionFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [clearOpen, setClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [expanded, setExpanded] = useState(() => new Set());

  const stats = useMemo(() => {
    let success = 0; let failed = 0; let bytes = 0;
    for (const h of history) {
      if (h.status === 'success') { success += 1; bytes += Number(h.size) || 0; }
      if (h.status === 'failed') failed += 1;
    }
    return { success, failed, bytes, total: history.length };
  }, [history]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return history.filter((h) => {
      if (actionFilter !== 'all' && h.action !== actionFilter) return false;
      if (statusFilter !== 'all' && h.status !== statusFilter) return false;
      if (q) {
        const hay = `${h.title || ''} ${h.artist || ''} ${h.outputPath || ''} ${h.sourcePath || ''} ${h.error || ''} ${h.quality || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [history, actionFilter, statusFilter, query]);

  const hasFilter = actionFilter !== 'all' || statusFilter !== 'all' || query.trim() !== '';

  function resetFilters() {
    setActionFilter('all'); setStatusFilter('all'); setQuery('');
  }

  function toggleExpand(id) {
    setExpanded((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }

  async function doClear() {
    setClearing(true);
    try {
      await onClearHistory();
      setClearOpen(false);
      toast && toast('历史记录已清空', 'success');
    } catch (err) {
      toast && toast(err.message || '清空历史失败', 'error');
    } finally { setClearing(false); }
  }

  return (
    <div className="page history-page">
      <header className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">每一步都有迹可循</div>
          <h1>历史记录</h1>
          <p>转换与下载结果都会自动记在这里；没有成功的歌曲，也能看到具体原因。</p>
        </div>
        <div className="page-head-actions">
          <button type="button" className="btn btn-ghost-danger btn-sm" onClick={() => setClearOpen(true)} disabled={history.length === 0}>
            <Trash2 size={14} /> 清空历史
          </button>
        </div>
      </header>

      <div className="stat-grid">
        <div className="stat-card glass">
          <span className="stat-icon tone-green"><CheckCircle2 size={19} /></span>
          <div><div className="stat-value">{stats.success}</div><div className="stat-label">成功任务</div></div>
        </div>
        <div className="stat-card glass">
          <span className="stat-icon tone-blue"><HardDrive size={19} /></span>
          <div><div className="stat-value">{stats.bytes > 0 ? formatBytes(stats.bytes) : '0 MB'}</div><div className="stat-label">累计处理音频</div></div>
        </div>
        <div className="stat-card glass">
          <span className="stat-icon tone-red"><AlertCircle size={19} /></span>
          <div><div className="stat-value">{stats.failed}</div><div className="stat-label">失败记录</div></div>
        </div>
        <div className="stat-card glass">
          <span className="stat-icon tone-violet"><HistoryIcon size={19} /></span>
          <div><div className="stat-value">{stats.total}</div><div className="stat-label">全部记录</div></div>
        </div>
      </div>

      <div className="history-filter glass">
        <div className="filter-pills" role="tablist" aria-label="记录类型">
          {[
            { v: 'all', label: '全部' }, { v: 'convert', label: '转换' }, { v: 'download', label: '下载' },
          ].map((x) => (
            <button key={x.v} type="button" role="tab" aria-selected={actionFilter === x.v} className={cx('filter-pill', actionFilter === x.v && 'is-active')} onClick={() => setActionFilter(x.v)}>{x.label}</button>
          ))}
        </div>
        <div className="filter-search">
          <Search size={15} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索歌名、歌手或路径…" aria-label="搜索历史记录" />
          {query ? <button type="button" className="filter-search-clear" onClick={() => setQuery('')} aria-label="清空搜索"><XCircle size={14} /></button> : null}
        </div>
        <Select
          value={statusFilter}
          onChange={setStatusFilter}
          ariaLabel="按状态筛选"
          className="history-status-select"
          options={[
            { value: 'all', label: '全部状态' }, { value: 'success', label: '成功' }, { value: 'failed', label: '失败' },
            { value: 'skipped', label: '已跳过' }, { value: 'cancelled', label: '已取消' },
          ]}
        />
        {hasFilter ? <button type="button" className="btn btn-ghost btn-xs" onClick={resetFilters}><RefreshCw size={13} /> 重置筛选</button> : null}
      </div>

      <div className="history-list-wrap">
        {loading ? (
          <div className="history-empty glass"><Spinner size={22} /><span>正在读取历史记录…</span></div>
        ) : history.length === 0 ? (
          <div className="history-empty glass">
            <div className="history-empty-art"><HistoryIcon size={32} /></div>
            <h3>还没有历史记录</h3>
            <p>去转换一首 NCM，或者到网易云音乐里下载喜欢的歌吧。每一次成功和失败都会记在这里。</p>
            <div className="history-empty-actions">
              <button type="button" className="btn btn-primary" onClick={() => onNavigate && onNavigate('convert')}><ArrowLeftRight size={15} /> 去转换歌曲</button>
              <button type="button" className="btn btn-soft" onClick={() => onNavigate && onNavigate('netease')}><CloudDownload size={15} /> 去网易云下载</button>
            </div>
          </div>
        ) : filtered.length === 0 ? (
          <div className="history-empty is-filter glass">
            <div className="history-empty-art"><Search size={28} /></div>
            <h3>没有符合条件的记录</h3>
            <p>试试更换筛选条件，或者清空搜索关键词。</p>
            <button type="button" className="btn btn-soft btn-sm" onClick={resetFilters}>重置筛选</button>
          </div>
        ) : (
          <div className="history-list">
            {filtered.map((h) => {
              const isConvert = h.action === 'convert';
              const playable = h.status === 'success' && h.outputPath && ['flac', 'mp3'].includes(String(h.format || '').toLowerCase());
              const showExpanded = expanded.has(h.id);
              return (
                <div key={h.id} className={cx('history-row glass-lite', `is-${h.status}`)}>
                  <div className={cx('hist-icon', isConvert ? 'is-convert' : 'is-download')}>
                    {isConvert ? <ArrowLeftRight size={19} /> : <CloudDownload size={19} />}
                  </div>
                  <div className="hist-main">
                    <div className="hist-top">
                      <span className="hist-title" title={h.title}>{h.title || '未知歌曲'}</span>
                      {h.artist ? <span className="hist-artist">{h.artist}</span> : null}
                      <Badge tone={STATUS_TONE[h.status] || 'neutral'}>{STATUS_TEXT[h.status] || h.status}</Badge>
                    </div>
                    <div className="hist-meta">
                      <span className="hist-kind">{isConvert ? 'NCM 转换' : '网易云下载'}</span>
                      {h.format ? <span className={`hist-fmt tone-${formatTone(h.format)}`}>{formatFormat(h.format)}</span> : null}
                      {h.quality ? <span>{h.quality}</span> : null}
                      {h.size ? <span>{formatBytes(h.size)}</span> : null}
                      {h.elapsedMs ? <span className="hist-elapsed"><Clock3 size={12} />{formatElapsed(h.elapsedMs)}</span> : null}
                      <span className="hist-time">{formatDateTime(h.timestamp)}</span>
                    </div>
                    {h.outputPath ? (
                      <div className={cx('hist-path', !showExpanded && 'is-clamped')} title={h.outputPath}>
                        <FolderOpen size={13} /><span>{h.outputPath}</span>
                      </div>
                    ) : null}
                    {h.error && h.status === 'failed' ? (
                      <div className="hist-reason is-error"><AlertCircle size={14} /><span><b>失败原因：</b>{h.error}</span></div>
                    ) : null}
                    {h.warning ? (
                      <div className="hist-reason is-warn"><AlertTriangle size={14} /><span>{h.warning}</span></div>
                    ) : null}
                    {h.error && h.status !== 'failed' ? (
                      <div className="hist-reason is-warn"><AlertTriangle size={14} /><span>{h.error}</span></div>
                    ) : null}
                  </div>
                  <div className="hist-actions">
                    {playable ? (
                      <button type="button" className="icon-btn icon-btn-sm" title="播放试听" aria-label="播放试听" onClick={() => onPlay && onPlay({
                        path: h.outputPath, title: h.title, artist: h.artist, cover: '',
                      })}><Play size={15} fill="currentColor" /></button>
                    ) : null}
                    {h.status === 'success' && h.outputPath ? (
                      <button type="button" className="icon-btn icon-btn-sm" title="打开所在位置" aria-label="打开所在位置" onClick={() => onOpenOutput && onOpenOutput(h.outputPath)}><FolderOpen size={16} /></button>
                    ) : null}
                    {h.status === 'failed' && isConvert && h.sourcePath ? (
                      <button type="button" className="btn btn-soft btn-xs" onClick={() => onRetryEntry && onRetryEntry(h)}><RotateCcw size={13} /> 重新导入</button>
                    ) : null}
                    {h.status === 'failed' && !isConvert ? (
                      <button type="button" className="btn btn-soft btn-xs" onClick={() => onNavigate && onNavigate('netease')}><CloudDownload size={13} /> 去网易云</button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {history.length > 0 && filtered.length > 0 ? (
        <div className="history-foot">显示 {filtered.length} / {history.length} 条记录 · 最多保留最近 600 条</div>
      ) : null}

      <ConfirmDialog
        open={clearOpen}
        tone="danger"
        title="清空全部历史记录？"
        message="只会删除这份历史清单，不会删除任何已经转换或下载的音乐文件。此操作无法撤销。"
        confirmLabel={clearing ? '清空中…' : '清空历史'}
        cancelLabel="取消"
        loading={clearing}
        onConfirm={doClear}
        onCancel={() => setClearOpen(false)}
      />
    </div>
  );
}
