import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Search, X, QrCode, LogOut, RefreshCw, Play, Pause, FolderOpen, Download, CloudDownload,
  CheckCircle2, AlertCircle, AlertTriangle, FileText, ListMusic, ChevronRight, ChevronDown,
  LoaderCircle, Info, ShieldCheck, Music2, Disc3, Clock3, HardDrive, Headphones, Sparkles,
  ListChecks, RotateCcw, ExternalLink, User, ArrowLeft,
} from 'lucide-react';
import {
  CheckBox, Switch, Select, Spinner, ProgressBar, Badge,
} from '../components/controls';
import Cover from '../components/Cover';
import { Modal, ModalHeader, ConfirmDialog } from '../components/Modal';
import {
  cx, formatBytes, formatDuration, formatElapsed, formatFormat, formatTone,
  audioSpecText, stageLabel, statusLabel, qualityText,
} from '../lib/format';

const QUALITY_OPTIONS = [
  { value: 'lossless', label: '无损优先（FLAC）' },
  { value: 'hires', label: 'Hi-Res 优先' },
  { value: 'exhigh', label: '极高 · 320K' },
  { value: 'higher', label: '较高 · 192K' },
  { value: 'standard', label: '标准 · 128K' },
];

function summarizeState(state) {
  const items = Object.values(state?.items || {});
  return {
    success: items.filter((x) => x.status === 'success').length,
    failed: items.filter((x) => x.status === 'failed').length,
    skipped: items.filter((x) => x.status === 'skipped').length,
    cancelled: items.filter((x) => x.status === 'cancelled').length,
    finished: items.filter((x) => ['success', 'failed', 'skipped', 'cancelled'].includes(x.status)).length,
  };
}

function LoginModal({ open, onClose, onSuccess, toast }) {
  const [phase, setPhase] = useState('loading');
  const [qr, setQr] = useState(null);
  const [message, setMessage] = useState('正在生成登录二维码…');
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    let timer = null;
    let key = null;
    let transientErrors = 0;
    setPhase('loading');
    setQr(null);
    setMessage('正在生成登录二维码…');

    async function poll() {
      if (cancelled || !key) return;
      try {
        const res = await window.omni.netease.qrCheck(key);
        if (cancelled) return;
        if (res.code === 803) {
          setPhase('success');
          setMessage('登录成功');
          try { await onSuccess(res.session, res.profile); } catch { /* ignore */ }
          timer = setTimeout(() => { if (!cancelled) onClose(); }, 900);
          return;
        }
        if (res.code === 800) {
          setPhase('expired');
          setMessage(res.message || '二维码已过期，请点击刷新');
          return;
        }
        if (res.code === 802) {
          transientErrors = 0;
          setPhase('scanned');
          setMessage(res.message || '已扫码，请在手机上确认登录');
        } else if (res.transient) {
          transientErrors += 1;
          setPhase(transientErrors >= 3 ? 'unstable' : 'waiting');
          setMessage(res.message || '网络波动，正在重试…');
          if (transientErrors >= 5) return;
        } else {
          transientErrors = 0;
          if (phase !== 'scanned') { setPhase('waiting'); }
          setMessage(res.message || '请使用网易云音乐 App 扫码登录');
        }
        timer = setTimeout(poll, 2000);
      } catch (err) {
        if (cancelled) return;
        transientErrors += 1;
        if (transientErrors >= 3) { setPhase('unstable'); setMessage(err.message || '网络不稳定，请稍后刷新'); }
        if (transientErrors < 5) timer = setTimeout(poll, 2400);
      }
    }

    (async () => {
      try {
        const res = await window.omni.netease.qrCreate();
        if (cancelled) return;
        key = res.key;
        setQr(res);
        setPhase('waiting');
        setMessage('请使用网易云音乐 App 扫一扫');
        timer = setTimeout(poll, 1200);
      } catch (err) {
        if (cancelled) return;
        setPhase('error');
        setMessage(err.message || '二维码生成失败，请稍后重试');
        toast && toast(err.message || '二维码生成失败', 'error');
      }
    })();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tick]);

  const blocked = phase === 'expired' || phase === 'error' || phase === 'unstable';
  const statusTone = phase === 'success' ? 'ok' : blocked ? 'warn' : phase === 'scanned' ? 'accent' : 'muted';
  return (
    <Modal open={open} onClose={phase === 'success' ? undefined : onClose} width={428} className="login-modal" labelledBy="login-title">
      <ModalHeader
        icon={QrCode}
        id="login-title"
        title="扫码登录网易云音乐"
        subtitle="登录后即可查看你的歌单，并获取账号可用的下载音质。"
        onClose={phase === 'success' ? undefined : onClose}
      />
      <div className="login-body">
        <div className={cx('qr-frame', blocked && 'is-blocked', phase === 'success' && 'is-success', (phase === 'waiting' || phase === 'scanned') && 'is-scanning')}>
          {qr && qr.qrDataUrl ? <img src={qr.qrDataUrl} alt="网易云音乐登录二维码" draggable={false} /> : (
            <div className="qr-skeleton"><Spinner size={26} /></div>
          )}
          {(phase === 'waiting' || phase === 'scanned') ? <span className="qr-scanline" aria-hidden="true" /> : null}
          {phase === 'scanned' ? <span className="qr-badge"><CheckCircle2 size={16} /> 已扫码</span> : null}
          {phase === 'success' ? <div className="qr-result"><CheckCircle2 size={48} /><span>登录成功</span></div> : null}
          {blocked ? (
            <div className="qr-overlay">
              <AlertCircle size={26} />
              <span>{phase === 'expired' ? '二维码已过期' : '需要重新获取'}</span>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setTick((v) => v + 1)}>
                <RefreshCw size={13} /> 刷新二维码
              </button>
            </div>
          ) : null}
        </div>
        <div className={`login-status login-status-${statusTone}`} role="status">
          {phase === 'loading' || phase === 'scanned' ? <Spinner size={14} /> : phase === 'success' ? <CheckCircle2 size={15} /> : blocked ? <AlertCircle size={15} /> : <QrCode size={15} />}
          <span>{message}</span>
        </div>
        <div className="login-steps">
          <span><b>1</b> 打开网易云音乐 App</span>
          <ChevronRight size={13} />
          <span><b>2</b> 扫一扫</span>
          <ChevronRight size={13} />
          <span><b>3</b> 手机确认登录</span>
        </div>
        <div className="login-privacy"><ShieldCheck size={14} /><span>登录凭证使用系统加密保存在本机，只用于查询歌单与申请下载链接，不会发往其它服务。</span></div>
        <div className="login-actions">
          <button type="button" className="btn btn-soft btn-sm" disabled={phase === 'loading' || phase === 'success'} onClick={() => setTick((v) => v + 1)}>
            <RefreshCw size={14} /> 换一张二维码
          </button>
          <button type="button" className="btn btn-soft btn-sm" onClick={onClose} disabled={phase === 'success'}>取消</button>
        </div>
      </div>
    </Modal>
  );
}

function SelectedSongsModal({ open, onClose, list, onRemove, onClear, onStart, busy }) {
  return (
    <Modal open={open} onClose={onClose} width={560} className="selected-modal" labelledBy="selected-title">
      <ModalHeader icon={ListChecks} id="selected-title" title="已选歌曲" subtitle={`共 ${list.length} 首，将使用当前下载设置处理。`} onClose={onClose} />
      <div className="selected-list">
        {list.length === 0 ? <div className="selected-empty">还没有选择歌曲</div> : list.map((s) => (
          <div className="selected-row" key={s.id}>
            <Cover src={s.cover} size={38} radius={10} />
            <div className="selected-main">
              <div className="selected-name">{s.name}</div>
              <div className="selected-artist">{s.artist} · {s.album || '未知专辑'}</div>
            </div>
            <span className="selected-duration">{formatDuration(s.durationMs)}</span>
            <button type="button" className="icon-btn icon-btn-sm" aria-label="移除" onClick={() => onRemove(s.id)}><X size={15} /></button>
          </div>
        ))}
      </div>
      <div className="selected-footer">
        <button type="button" className="btn btn-ghost-danger btn-sm" onClick={onClear} disabled={!list.length || busy}>清空已选</button>
        <div className="detail-footer-right">
          <button type="button" className="btn btn-soft" onClick={onClose}>关闭</button>
          <button type="button" className="btn btn-primary" onClick={() => { onClose(); onStart(); }} disabled={!list.length || busy}>
            <Download size={15} /> 开始下载
          </button>
        </div>
      </div>
    </Modal>
  );
}

function DownloadReportModal({ open, onClose, state, onCancel, onOpenOutput, onPlay, onRetryFailed, onOpenDir }) {
  if (!state) return null;
  const summary = summarizeState(state);
  const running = state.status === 'running';
  const items = Object.values(state.items || {});
  return (
    <Modal open={open} onClose={onClose} width={760} className="report-modal" labelledBy="report-title">
      <ModalHeader
        icon={CloudDownload}
        id="report-title"
        title="下载任务详情"
        subtitle={running ? '正在下载并整理歌曲，你可以关闭此窗口，任务会继续。' : '下载结果与原因都会保留在这里，也会记录到历史。'}
        onClose={onClose}
      />
      <div className="report-summary">
        <span className="report-count ok"><CheckCircle2 size={15} />成功 {summary.success}</span>
        {summary.failed ? <span className="report-count fail"><AlertCircle size={15} />失败 {summary.failed}</span> : null}
        {summary.skipped ? <span className="report-count skip">跳过 {summary.skipped}</span> : null}
        {summary.cancelled ? <span className="report-count cancel">取消 {summary.cancelled}</span> : null}
        <span className="report-total">共 {state.total} 首</span>
        {running ? <div className="report-progress"><ProgressBar value={state.progress || 0} height={5} /></div> : null}
      </div>
      <div className="report-list">
        {items.map((it) => {
          const pct = Math.round((it.progress || 0) * 100);
          const playable = it.status === 'success' && it.outputPath && ['flac', 'mp3'].includes(it.format);
          const msg = it.error || it.warning || '';
          return (
            <div key={it.key} className="report-row">
              <div className="report-icon">
                {it.status === 'success' ? <CheckCircle2 size={18} /> : it.status === 'failed' ? <AlertCircle size={18} /> : it.status === 'skipped' ? <AlertTriangle size={18} /> : it.status === 'cancelled' ? <X size={18} /> : <Spinner size={17} />}
              </div>
              <Cover src={it.cover} size={38} radius={10} />
              <div className="report-main">
                <div className="report-name">{it.name} <span className="report-artist">{it.artist}</span></div>
                <div className="report-state">
                  {it.status === 'working' ? `${stageLabel(it.stage, it.status)} ${pct}%` : statusLabel(it.status)}
                  {it.quality ? <span> · {it.quality}</span> : null}
                  {it.format ? <span> · {String(it.format).toUpperCase()}</span> : null}
                  {it.bytes ? <span> · {formatBytes(it.bytes)}</span> : null}
                </div>
                {it.status === 'working' ? <div className="report-row-progress"><ProgressBar value={it.progress || 0} height={4} /></div> : null}
                {it.outputPath && it.status === 'success' ? <div className="report-path" title={it.outputPath}>{it.outputPath}</div> : null}
                {msg ? <div className={cx('report-msg', it.error ? 'is-error' : 'is-warn')}>{msg}</div> : null}
              </div>
              {it.status === 'success' && it.outputPath ? (
                <div className="report-actions">
                  {playable ? <button type="button" className="icon-btn icon-btn-sm" title="播放试听" onClick={() => { onPlay(it); onClose(); }}><Play size={14} fill="currentColor" /></button> : null}
                  <button type="button" className="icon-btn icon-btn-sm" title="打开所在位置" onClick={() => onOpenOutput(it.outputPath)}><FolderOpen size={15} /></button>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="report-footer">
        <div className="detail-footer-left">
          {running ? (
            <button type="button" className="btn btn-ghost-danger btn-sm" onClick={() => onCancel(state.jobId)} disabled={state.cancelling}>
              <X size={14} /> {state.cancelling ? '正在取消…' : '取消下载'}
            </button>
          ) : (
            <>
              {summary.failed > 0 ? <button type="button" className="btn btn-soft btn-sm" onClick={() => { onRetryFailed(); onClose(); }}><RotateCcw size={14} /> 重试失败（{summary.failed}）</button> : null}
              <button type="button" className="btn btn-soft btn-sm" onClick={() => onOpenDir()}><FolderOpen size={14} /> 打开下载目录</button>
            </>
          )}
        </div>
        <button type="button" className="btn btn-primary" onClick={onClose}>知道了</button>
      </div>
    </Modal>
  );
}

function SongSkeleton({ rows = 6 }) {
  return (
    <div className="song-skeleton" aria-hidden="true">
      {Array.from({ length: rows }).map((_, i) => (
        <div className="skeleton-row" key={i}>
          <span className="sk sk-check" /><span className="sk sk-cover" />
          <div className="sk-lines"><span className="sk sk-line long" /><span className="sk sk-line short" /></div>
          <span className="sk sk-line mid" /><span className="sk sk-line tiny" />
        </div>
      ))}
    </div>
  );
}

const EMPTY_ARTIST_SEARCH = { term: '', items: [], total: 0, loading: false, hasMore: false, error: '' };
const EMPTY_ALBUM_SEARCH = { term: '', items: [], total: 0, loading: false, hasMore: false, error: '' };

function UserOverview({ userView, onOpenPlaylist, onBackMine }) {
  if (!userView) return null;
  if (userView.error) {
    return (
      <div className="user-view">
        <div className="nm-empty user-error">
          <div className="nm-empty-icon is-error"><AlertCircle size={26} /></div>
          <div className="nm-empty-title">没有找到这个用户</div>
          <div className="nm-empty-text">{userView.error}</div>
          <button type="button" className="btn btn-primary btn-sm" onClick={onBackMine}><ArrowLeft size={14} /> 返回我的歌单</button>
        </div>
      </div>
    );
  }
  const profile = userView.profile || {};
  return (
    <div className="user-view">
      <div className="user-hero glass-lite">
        <div className="user-hero-avatar">
          {profile.avatarUrl
            ? <img src={profile.avatarUrl} alt="" referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.style.display = 'none'; }} />
            : <User size={26} />}
        </div>
        <div className="user-hero-copy">
          <div className="user-hero-kicker"><User size={12} /> 网易云用户主页</div>
          <h2 className="user-hero-name">{profile.nickname || '网易云用户'}<span>用户 ID {profile.userId || userView.uid}</span></h2>
          {profile.signature ? <p className="user-hero-sign" title={profile.signature}>{profile.signature}</p> : <p className="user-hero-sign is-empty">TA 还没有填写个人简介</p>}
        </div>
        <div className="user-hero-side">
          <span className="user-playlist-stat"><b>{userView.playlists.length}</b> 个公开歌单</span>
          <button type="button" className="btn btn-soft btn-sm" onClick={onBackMine}><ArrowLeft size={14} /> 返回我的歌单</button>
        </div>
      </div>
      <div className="user-sect-head">
        <span><ListMusic size={15} /> 公开歌单</span>
        <span>只显示公开可见的歌单 · 点击进入后可以勾选歌曲下载</span>
      </div>
      {userView.playlists.length === 0 ? (
        <div className="nm-empty">
          <div className="nm-empty-icon"><ListMusic size={26} /></div>
          <div className="nm-empty-title">这个用户没有公开歌单</div>
          <div className="nm-empty-text">对方可能没有公开歌单，或者设置了隐私权限。</div>
        </div>
      ) : (
        <div className="user-playlist-grid">
          {userView.playlists.map((p) => (
            <button key={p.id} type="button" className="user-playlist-card" onClick={() => onOpenPlaylist(p)} title={p.name}>
              <Cover src={p.cover} size={48} radius={13} alt="" />
              <span className="user-playlist-copy">
                <b>{p.name}</b>
                <span>{p.trackCount} 首{p.subscribed ? ' · 你收藏的歌单' : ''}{p.creator && p.creatorId && p.creatorId !== (userView.profile && userView.profile.userId) ? ` · ${p.creator}` : ''}</span>
              </span>
              <ChevronRight size={16} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ArtistCards({ artists, onOpen }) {
  return (
    <div className="artist-card-grid">
      {artists.map((a) => (
        <button key={a.id} type="button" className="artist-card" onClick={() => onOpen(a)} title={`查看 ${a.name} 的歌曲与专辑`}>
          <Cover src={a.cover} size={64} radius={32} alt="" />
          <span className="artist-card-copy">
            <b>{a.name}</b>
            {a.alias ? <span className="artist-card-alias">{a.alias}</span> : null}
            <span className="artist-card-meta">{a.albumSize ? `${a.albumSize} 张专辑` : '歌手'}{a.musicSize ? ` · ${a.musicSize} 首歌曲` : ''}</span>
          </span>
          <ChevronRight size={17} />
        </button>
      ))}
    </div>
  );
}

function AlbumCards({ albums, onOpen }) {
  return (
    <div className="album-card-grid">
      {albums.map((a) => (
        <button key={a.id} type="button" className="album-card" onClick={() => onOpen(a)} title={`查看专辑《${a.name}》的歌曲`}>
          <span className="album-card-cover"><Cover src={a.cover} size={76} radius={12} alt="" /></span>
          <span className="album-card-copy">
            <b>{a.name}</b>
            <span className="album-card-artist">{a.artist || '未知歌手'}</span>
            <span className="album-card-meta">
              {a.publishTime ? `${new Date(a.publishTime).getFullYear()} · ` : ''}{a.trackCount ? `${a.trackCount} 首` : (a.type || '专辑')}
            </span>
          </span>
        </button>
      ))}
    </div>
  );
}

/** Song table reused by artist and album sub-pages. */
function SongTable({ songs, loading, error, onRetry, selected, onToggle, localMatches, emptyTitle, emptyText }) {
  return (
    <>
      <div className="song-table-head" role="row">
        <span /><span>歌曲 / 歌手</span><span className="nt-col-album">专辑</span><span>时长</span><span>本地</span><span>权益</span>
      </div>
      <div className="song-list" role="rowgroup">
        {loading && songs.length === 0 ? <SongSkeleton rows={6} /> : null}
        {!loading && error ? (
          <div className="nm-empty">
            <div className="nm-empty-icon is-error"><AlertCircle size={26} /></div>
            <div className="nm-empty-title">加载歌曲失败</div>
            <div className="nm-empty-text">{error}</div>
            {onRetry ? <button type="button" className="btn btn-soft btn-sm" onClick={onRetry}><RefreshCw size={14} /> 重试</button> : null}
          </div>
        ) : null}
        {!loading && !error && songs.length === 0 ? (
          <div className="nm-empty">
            <div className="nm-empty-icon"><ListMusic size={26} /></div>
            <div className="nm-empty-title">{emptyTitle || '没有歌曲'}</div>
            <div className="nm-empty-text">{emptyText || '这里暂时没有可显示的歌曲。'}</div>
          </div>
        ) : null}
        {songs.map((song) => {
          const match = localMatches && localMatches[song.id];
          const matchTip = match && match.matches && match.matches.length
            ? match.matches.slice(0, 8).map((m) => `${formatFormat(m.format)}${m.confidence === 'suspected' && m.reason ? `（${m.reason}）` : ''} · ${m.path}`).join('\n')
            : '';
          return (
            <div key={song.id} className={cx('nt-row', selected.has(song.id) && 'is-selected')} role="row" onClick={() => onToggle(song.id)}>
              <div role="cell"><CheckBox checked={selected.has(song.id)} onChange={() => onToggle(song.id)} ariaLabel={`选择 ${song.name}`} /></div>
              <div className="nt-main" role="cell">
                <Cover src={song.cover} size={42} radius={11} alt="" />
                <div className="nt-copy">
                  <div className="nt-name" title={song.name}>{song.name}{song.alias ? <span className="nt-alias">{song.alias}</span> : null}</div>
                  <div className="nt-artist" title={song.artist}>{song.artist}</div>
                </div>
              </div>
              <div className="nt-album nt-col-album" role="cell" title={song.album}>{song.album || '—'}</div>
              <div className="nt-duration" role="cell">{formatDuration(song.durationMs)}</div>
              <div className="nt-local" role="cell">
                {match && match.status ? (
                  <span className={cx('local-pill', match.status === 'owned' ? 'is-owned' : 'is-suspected')} title={matchTip}>
                    {match.status === 'owned' ? <CheckCircle2 size={11} /> : <AlertCircle size={11} />}
                    <span className="local-label">{match.status === 'owned' ? '已有' : '疑似'}</span>
                    <span className="local-formats">{match.formats.slice(0, 4).map((f) => <em key={f}>{formatFormat(f)}</em>)}</span>
                  </span>
                ) : <span className="local-none" title="本地曲库中暂未匹配到">—</span>}
              </div>
              <div className="nt-kind" role="cell">{song.kind ? <span className={`kind-chip kind-${song.kind === 'VIP' ? 'vip' : 'paid'}`}>{song.kind}</span> : <span className="nt-free">免费</span>}</div>
            </div>
          );
        })}
        {loading && songs.length > 0 ? <div className="list-loading"><Spinner size={15} /> 正在加载更多…</div> : null}
      </div>
    </>
  );
}

export default function NetEasePage({
  settings, updateSettings, toast, player, downloadState, onOpenOutput, onOpenDir, library,
}) {
  const [session, setSession] = useState(null);
  const [sessionLoading, setSessionLoading] = useState(true);
  const [loginOpen, setLoginOpen] = useState(false);
  const [logoutConfirm, setLogoutConfirm] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);

  const [playlists, setPlaylists] = useState([]);
  const [playlistsLoading, setPlaylistsLoading] = useState(false);
  const [activeId, setActiveId] = useState(null);
  const [tracks, setTracks] = useState([]);
  const [tracksTotal, setTracksTotal] = useState(0);
  const [tracksLoading, setTracksLoading] = useState(false);
  const [tracksHasMore, setTracksHasMore] = useState(false);
  const [tracksError, setTracksError] = useState('');
  const tracksReq = useRef(0);
  const tracksOwnerRef = useRef(null);

  const [searchInput, setSearchInput] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searchTotal, setSearchTotal] = useState(0);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchHasMore, setSearchHasMore] = useState(false);
  const [searchError, setSearchError] = useState('');
  const searchReq = useRef(0);

  const [scopeMode, setScopeMode] = useState('song'); // 'song' | 'user'
  const [userView, setUserView] = useState(null); // { uid, profile, playlists, error }
  const [userLoading, setUserLoading] = useState(false);
  const userReq = useRef(0);
  const [artistSearch, setArtistSearch] = useState(EMPTY_ARTIST_SEARCH);
  const artistSearchReq = useRef(0);
  const [artistView, setArtistView] = useState(null); // { artist, songs, albums, songsTotal, albumsTotal, ... }
  const artistViewReq = useRef(0);
  const [artistTab, setArtistTab] = useState('songs'); // songs | albums (inside an artist page)
  const [artistAlbumView, setArtistAlbumView] = useState(null); // album opened from an artist page
  const artistAlbumReq = useRef(0);
  const [albumSearch, setAlbumSearch] = useState(EMPTY_ALBUM_SEARCH);
  const albumSearchReq = useRef(0);
  const [albumView, setAlbumView] = useState(null); // album opened from album search
  const albumViewReq = useRef(0);
  const [userPlaylist, setUserPlaylist] = useState(null);
  const [playlistQuery, setPlaylistQuery] = useState('');
  const [playlistLoadingAll, setPlaylistLoadingAll] = useState(false);
  const loadingAllRef = useRef(false);
  const [localMatches, setLocalMatches] = useState({});

  const [selected, setSelected] = useState(new Map());
  const [selectedOpen, setSelectedOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [dlHiddenId, setDlHiddenId] = useState(null);
  const handledDlRef = useRef(downloadState && downloadState.status !== 'running' ? downloadState.jobId : null);

  const loggedIn = Boolean(session && session.loggedIn);
  const activePlaylist = playlists.find((p) => p.id === activeId) || null;
  const inSearch = Boolean(searchTerm);
  const artistSubMode = scopeMode === 'artist'
    ? (artistAlbumView ? 'artist-album' : artistView ? 'artist' : artistSearch.term ? 'artist-search' : '') : '';
  const albumSubMode = scopeMode === 'album' ? (albumView ? 'album' : albumSearch.term ? 'album-search' : '') : '';
  let viewMode = 'playlist';
  if (scopeMode === 'user' && userLoading) viewMode = 'user-loading';
  else if (scopeMode === 'user' && userView && !userPlaylist) viewMode = 'user';
  else if (artistSubMode) viewMode = artistSubMode;
  else if (albumSubMode) viewMode = albumSubMode;
  else if (scopeMode === 'song' && inSearch) viewMode = 'song-search';
  const inUserOverview = viewMode === 'user';
  const currentPlaylist = userPlaylist || activePlaylist;
  const playlistFilter = viewMode === 'playlist' && !inSearch && currentPlaylist && playlistQuery.trim() ? playlistQuery.trim().toLowerCase() : '';
  const detailSongs = viewMode === 'artist' ? (artistView?.songs || [])
    : viewMode === 'artist-album' ? (artistAlbumView?.songs || [])
      : viewMode === 'album' ? (albumView?.songs || []) : [];
  const listSongs = viewMode === 'song-search' ? searchResults
    : viewMode === 'playlist' ? (playlistFilter ? tracks.filter((s) => `${s.name} ${s.artist} ${s.album} ${s.alias || ''}`.toLowerCase().includes(playlistFilter)) : tracks)
      : detailSongs;
  const listTotal = viewMode === 'song-search' ? searchTotal
    : viewMode === 'playlist' ? (tracksTotal || currentPlaylist?.trackCount || 0)
      : viewMode === 'artist' ? (artistView?.songsTotal || detailSongs.length)
        : (viewMode === 'artist-album' ? (artistAlbumView?.songsTotal || detailSongs.length)
          : (viewMode === 'album' ? (albumView?.songsTotal || detailSongs.length) : 0));
  const listLoading = viewMode === 'song-search' ? searchLoading
    : viewMode === 'playlist' ? (tracksLoading || playlistLoadingAll)
      : viewMode === 'artist' ? Boolean(artistView?.songsLoading)
        : viewMode === 'artist-album' ? Boolean(artistAlbumView?.loading)
          : viewMode === 'album' ? Boolean(albumView?.loading)
            : viewMode === 'artist-search' ? artistSearch.loading
              : viewMode === 'album-search' ? albumSearch.loading : false;
  const listError = viewMode === 'song-search' ? searchError
    : viewMode === 'playlist' ? tracksError
      : viewMode === 'artist' ? (artistView?.songsError || '')
        : viewMode === 'artist-album' ? (artistAlbumView?.error || '')
          : viewMode === 'album' ? (albumView?.error || '')
            : viewMode === 'artist-search' ? artistSearch.error
              : viewMode === 'album-search' ? albumSearch.error : '';
  const listHasMore = viewMode === 'song-search' ? searchHasMore
    : viewMode === 'playlist' ? (playlistFilter ? false : tracksHasMore)
      : viewMode === 'artist' ? Boolean(artistView?.songsHasMore) : false;
  const dlRunning = downloadState?.status === 'running';
  const selectedList = useMemo(() => Array.from(selected.values()), [selected]);
  const selectedOnList = listSongs.filter((s) => selected.has(s.id)).length;
  const allOnListSelected = listSongs.length > 0 && selectedOnList === listSongs.length;
  const someOnListSelected = selectedOnList > 0 && !allOnListSelected;
  const listIdsKey = listSongs.map((s) => s.id).join(',');
  const libraryMatchVersion = library ? `${library.scannedAt}|${library.tracks?.length || 0}|${library.status}` : '0';
  const localOwnedCount = listSongs.reduce((n, s) => n + (localMatches[s.id]?.status === 'owned' ? 1 : 0), 0);
  const localSuspectedCount = listSongs.reduce((n, s) => n + (localMatches[s.id]?.status === 'suspected' ? 1 : 0), 0);

  const loadPlaylist = useCallback(async (playlist, append = false) => {
    const token = ++tracksReq.current;
    tracksOwnerRef.current = playlist.id;
    setTracksLoading(true);
    setTracksError('');
    if (!append) {
      setTracks([]);
      setTracksHasMore(false);
      setTracksTotal(playlist.trackCount || 0);
    }
    try {
      const offset = append ? tracks.length : 0;
      const res = await window.omni.netease.playlistTracks({ id: playlist.id, limit: 100, offset });
      if (token !== tracksReq.current) return;
      const base = append ? tracks : [];
      const seen = new Set(base.map((s) => s.id));
      const merged = [...base];
      for (const s of res.songs) {
        if (!seen.has(s.id)) { seen.add(s.id); merged.push(s); }
      }
      setTracks(merged);
      const total = playlist.trackCount || 0;
      setTracksTotal(total);
      setTracksHasMore(merged.length < total && res.songs.length > 0);
    } catch (err) {
      if (token === tracksReq.current) {
        setTracksError(err.message || '加载歌单失败');
        toast && toast(err.message || '加载歌单失败', 'error');
      }
    } finally {
      if (token === tracksReq.current) setTracksLoading(false);
    }
  }, [tracks, toast]);

  const fetchPlaylistsAndOpen = useCallback(async (sess) => {
    if (!sess || !sess.loggedIn) { setPlaylists([]); return; }
    resetArtistAlbumState();
    setScopeMode('song');
    setPlaylistsLoading(true);
    try {
      const list = await window.omni.netease.playlists();
      setPlaylists(list);
      if (list.length) {
        setActiveId(list[0].id);
        await loadPlaylist(list[0], false);
      } else {
        setActiveId(null);
        setTracks([]);
      }
    } catch (err) {
      toast && toast(err.message || '获取歌单失败', 'error');
    } finally {
      setPlaylistsLoading(false);
    }
  }, [loadPlaylist, toast]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const s = await window.omni.netease.session({ refresh: true });
        if (!alive) return;
        setSession(s);
        if (s && s.loggedIn) await fetchPlaylistsAndOpen(s);
      } catch (err) {
        if (alive) {
          setSession({ loggedIn: false, profile: null, note: err.message || '' });
          toast && toast(err.message || '暂时无法连接网易云音乐', 'error');
        }
      } finally {
        if (alive) setSessionLoading(false);
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!downloadState || downloadState.status === 'running' || !downloadState.jobId) return;
    if (handledDlRef.current === downloadState.jobId) return;
    handledDlRef.current = downloadState.jobId;
    setSelected((prev) => {
      const next = new Map(prev);
      for (const it of Object.values(downloadState.items || {})) {
        if (it.status === 'success' || it.status === 'skipped') next.delete(Number(it.id));
      }
      return next;
    });
  }, [downloadState]);

  useEffect(() => {
    let alive = true;
    if (!listSongs.length || !library || !(library.tracks || []).length) {
      setLocalMatches({});
      return undefined;
    }
    const payload = listSongs.map((s) => ({
      id: s.id, name: s.name, artist: s.artist, album: s.album, durationMs: s.durationMs, alias: s.alias || '',
    }));
    const timer = setTimeout(async () => {
      try {
        const res = await window.omni.library.match(payload);
        if (alive) setLocalMatches(res || {});
      } catch { /* local matching must never break browsing */ }
    }, 120);
    return () => { alive = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listIdsKey, libraryMatchVersion]);

  useEffect(() => {
    if (!currentPlaylist || inSearch || inUserOverview || !playlistQuery.trim()) return;
    if (playlistLoadingAll || loadingAllRef.current) return;
    const total = tracksTotal || currentPlaylist.trackCount || 0;
    if (total > 0 && tracks.length >= total) return;
    ensureFullPlaylist(currentPlaylist);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playlistQuery, currentPlaylist && currentPlaylist.id, tracks.length, tracksTotal, inSearch, inUserOverview, playlistLoadingAll]);

  async function ensureFullPlaylist(playlist) {
    if (!playlist || loadingAllRef.current) return;
    loadingAllRef.current = true;
    const token = ++tracksReq.current;
    setPlaylistLoadingAll(true);
    setTracksError('');
    try {
      let all = tracks.slice();
      let total = tracksTotal || playlist.trackCount || 0;
      let guard = 0;
      while (guard < 40) {
        guard += 1;
        const res = await window.omni.netease.playlistTracks({ id: playlist.id, limit: 500, offset: all.length });
        if (token !== tracksReq.current) return;
        if (!res.songs.length) break;
        const seen = new Set(all.map((s) => s.id));
        for (const s of res.songs) if (!seen.has(s.id)) { seen.add(s.id); all.push(s); }
        if (total > 0 && all.length >= total) break;
        if (res.songs.length < 500) break;
      }
      setTracks(all);
      if (all.length > total) setTracksTotal(all.length);
      setTracksHasMore(false);
    } catch (err) {
      if (token === tracksReq.current) {
        setTracksError(err.message || '加载完整歌单失败');
        toast && toast(err.message || '加载完整歌单失败', 'error');
      }
    } finally {
      if (token === tracksReq.current) setPlaylistLoadingAll(false);
      if (token === tracksReq.current) loadingAllRef.current = false;
    }
  }

  async function openPlaylist(p) {
    if (!inSearch && !userView && !userPlaylist && viewMode === 'playlist' && activeId === p.id && tracks.length && !tracksError) return;
    resetArtistAlbumState();
    setScopeMode('song');
    userReq.current += 1;
    setUserView(null);
    setUserPlaylist(null);
    setUserLoading(false);
    setPlaylistQuery('');
    loadingAllRef.current = false;
    setPlaylistLoadingAll(false);
    setActiveId(p.id);
    setSearchInput('');
    setSearchTerm('');
    setSearchResults([]);
    setSearchTotal(0);
    setSearchHasMore(false);
    setSearchError('');
    searchReq.current += 1;
    await loadPlaylist(p, false);
  }

  async function openUserPlaylist(p) {
    setUserPlaylist(p);
    setPlaylistQuery('');
    setTracks([]);
    setTracksError('');
    setTracksTotal(p.trackCount || 0);
    setTracksHasMore(false);
    loadingAllRef.current = false;
    setPlaylistLoadingAll(false);
    await loadPlaylist(p, false);
  }

  function backToUserOverview() {
    tracksReq.current += 1;
    loadingAllRef.current = false;
    setPlaylistLoadingAll(false);
    setTracksLoading(false);
    setUserPlaylist(null);
    tracksOwnerRef.current = null;
    setPlaylistQuery('');
    setTracks([]);
    setTracksError('');
    setTracksTotal(0);
    setTracksHasMore(false);
  }

  function backToMyMusic() {
    userReq.current += 1;
    resetArtistAlbumState();
    setScopeMode('song');
    setUserView(null);
    setUserPlaylist(null);
    setUserLoading(false);
    setPlaylistQuery('');
    loadingAllRef.current = false;
    setPlaylistLoadingAll(false);
    tracksOwnerRef.current = null;
    if (activePlaylist) loadPlaylist(activePlaylist, false);
    else { setTracks([]); setTracksTotal(0); setTracksError(''); }
  }

  function clearSearch() {
    searchReq.current += 1;
    setSearchInput('');
    setSearchTerm('');
    setSearchResults([]);
    setSearchTotal(0);
    setSearchHasMore(false);
    setSearchError('');
    setSearchLoading(false);
    const own = activePlaylist;
    if (own) {
      if (tracksOwnerRef.current !== own.id) loadPlaylist(own, false);
    } else if (tracksOwnerRef.current !== null) {
      tracksOwnerRef.current = null;
      setTracks([]); setTracksTotal(0); setTracksHasMore(false); setTracksError('');
    }
  }

  async function runSearch(query, append = false) {
    const q = String(query || '').trim();
    if (!q) { clearSearch(); return; }
    if (!append) {
      userReq.current += 1;
      setUserView(null); setUserPlaylist(null); setUserLoading(false);
      setPlaylistQuery('');
    }
    const token = ++searchReq.current;
    setSearchTerm(q);
    setSearchLoading(true);
    setSearchError('');
    if (!append) { setSearchResults([]); setSearchTotal(0); setSearchHasMore(false); }
    try {
      const offset = append ? searchResults.length : 0;
      const res = await window.omni.netease.search({ keywords: q, limit: 30, offset });
      if (token !== searchReq.current) return;
      const base = append ? searchResults : [];
      const seen = new Set(base.map((s) => s.id));
      const merged = [...base];
      for (const s of res.songs) if (!seen.has(s.id)) { seen.add(s.id); merged.push(s); }
      setSearchResults(merged);
      setSearchTotal(res.total);
      setSearchHasMore(Boolean(res.hasMore));
    } catch (err) {
      if (token === searchReq.current) {
        setSearchError(err.message || '搜索失败，请稍后再试');
        toast && toast(err.message || '搜索失败', 'error');
      }
    } finally {
      if (token === searchReq.current) setSearchLoading(false);
    }
  }

  function handleSearchSubmit(e) {
    if (e) e.preventDefault();
    if (scopeMode === 'user') runUserSearch();
    else if (scopeMode === 'artist') runArtistSearch(searchInput, false);
    else if (scopeMode === 'album') runAlbumSearch(searchInput, false);
    else runSearch(searchInput, false);
  }

  async function runUserSearch() {
    const raw = searchInput.trim();
    let uid = null;
    if (/^\d+$/.test(raw)) uid = Number(raw);
    else {
      const m = raw.match(/[?&]id=(\d+)/) || raw.match(/\/(?:user|home)\/(\d+)/) || raw.match(/(\d{5,})/);
      if (m) uid = Number(m[1]);
    }
    if (!uid || !Number.isInteger(uid) || uid <= 0) {
      toast && toast('请输入网易云用户数字 ID，或粘贴带用户 ID 的个人主页链接', 'info');
      return;
    }
    const token = ++userReq.current;
    setUserLoading(true); setUserView(null); setUserPlaylist(null);
    setPlaylistQuery(''); setPlaylistLoadingAll(false); loadingAllRef.current = false;
    tracksOwnerRef.current = null;
    tracksReq.current += 1; setTracks([]); setTracksTotal(0); setTracksError(''); setTracksLoading(false); setTracksHasMore(false);
    searchReq.current += 1; setSearchTerm(''); setSearchResults([]); setSearchTotal(0); setSearchHasMore(false); setSearchError(''); setSearchLoading(false);
    try {
      const res = await window.omni.netease.user(uid);
      if (token !== userReq.current) return;
      setUserView({ uid, profile: res.profile, playlists: res.playlists || [], error: '' });
    } catch (err) {
      if (token === userReq.current) {
        setUserView({ uid, profile: null, playlists: [], error: err.message || '查询用户失败' });
        toast && toast(err.message || '查询用户失败', 'error');
      }
    } finally { if (token === userReq.current) setUserLoading(false); }
  }

  function handleSearchInput(e) {
    const v = e.target.value;
    setSearchInput(v);
    if (!v.trim()) {
      if (scopeMode === 'song' && inSearch) clearSearch();
      else if (scopeMode === 'artist' && (artistSearch.term || artistView)) resetArtistAlbumState();
      else if (scopeMode === 'album' && (albumSearch.term || albumView)) resetArtistAlbumState();
      else if (scopeMode === 'user' && (userView || userLoading)) {
        userReq.current += 1; setUserLoading(false); setUserView(null); setUserPlaylist(null); backToMyMusic();
      }
    }
  }

  function loadMore() {
    if (listLoading || !listHasMore) return;
    if (inSearch) runSearch(searchTerm, true);
    else if (currentPlaylist) loadPlaylist(currentPlaylist, true);
  }

  function resetArtistAlbumState() {
    artistSearchReq.current += 1;
    artistViewReq.current += 1;
    artistAlbumReq.current += 1;
    albumSearchReq.current += 1;
    albumViewReq.current += 1;
    setArtistSearch(EMPTY_ARTIST_SEARCH);
    setArtistView(null);
    setArtistAlbumView(null);
    setAlbumSearch(EMPTY_ALBUM_SEARCH);
    setAlbumView(null);
  }

  function switchScope(next) {
    setScopeMode(next);
    userReq.current += 1;
    searchReq.current += 1;
    resetArtistAlbumState();
    setUserView(null); setUserPlaylist(null); setUserLoading(false);
    setSearchTerm(''); setSearchResults([]); setSearchTotal(0); setSearchHasMore(false); setSearchError(''); setSearchLoading(false);
    setPlaylistQuery('');
    loadingAllRef.current = false; setPlaylistLoadingAll(false);
    const own = activePlaylist;
    if (own) {
      if (tracksOwnerRef.current !== own.id) loadPlaylist(own, false);
    } else if (tracksOwnerRef.current !== null) {
      tracksOwnerRef.current = null;
      setTracks([]); setTracksTotal(0); setTracksHasMore(false); setTracksError(''); setTracksLoading(false);
    }
  }

  async function runArtistSearch(query, append = false) {
    const q = String(query || '').trim();
    if (!q) { resetArtistAlbumState(); return; }
    if (!append) {
      artistViewReq.current += 1; artistAlbumReq.current += 1;
      setArtistView(null); setArtistAlbumView(null);
      setArtistSearch({ ...EMPTY_ARTIST_SEARCH, term: q, loading: true });
    } else {
      setArtistSearch((prev) => ({ ...prev, loading: true, error: '' }));
    }
    const token = ++artistSearchReq.current;
    try {
      const offset = append ? artistSearch.items.length : 0;
      const res = await window.omni.netease.searchArtists({ keywords: q, limit: 30, offset });
      if (token !== artistSearchReq.current) return;
      setArtistSearch((prev) => {
        const base = append ? prev.items : [];
        const seen = new Set(base.map((x) => x.id));
        const items = [...base];
        for (const a of res.artists || []) if (!seen.has(a.id)) { seen.add(a.id); items.push(a); }
        return { ...prev, term: q, items, total: Number(res.total) || 0, hasMore: Boolean(res.hasMore), loading: false, error: '' };
      });
    } catch (err) {
      if (token === artistSearchReq.current) {
        setArtistSearch((prev) => ({ ...prev, loading: false, error: err.message || '搜索歌手失败' }));
        toast && toast(err.message || '搜索歌手失败', 'error');
      }
    }
  }

  async function runAlbumSearch(query, append = false) {
    const q = String(query || '').trim();
    if (!q) { resetArtistAlbumState(); return; }
    if (!append) {
      albumViewReq.current += 1;
      setAlbumView(null);
      setAlbumSearch({ ...EMPTY_ALBUM_SEARCH, term: q, loading: true });
    } else {
      setAlbumSearch((prev) => ({ ...prev, loading: true, error: '' }));
    }
    const token = ++albumSearchReq.current;
    try {
      const offset = append ? albumSearch.items.length : 0;
      const res = await window.omni.netease.searchAlbums({ keywords: q, limit: 30, offset });
      if (token !== albumSearchReq.current) return;
      setAlbumSearch((prev) => {
        const base = append ? prev.items : [];
        const seen = new Set(base.map((x) => x.id));
        const items = [...base];
        for (const a of res.albums || []) if (!seen.has(a.id)) { seen.add(a.id); items.push(a); }
        return { ...prev, term: q, items, total: Number(res.total) || 0, hasMore: Boolean(res.hasMore), loading: false, error: '' };
      });
    } catch (err) {
      if (token === albumSearchReq.current) {
        setAlbumSearch((prev) => ({ ...prev, loading: false, error: err.message || '搜索专辑失败' }));
        toast && toast(err.message || '搜索专辑失败', 'error');
      }
    }
  }

  async function openArtist(artist, keepTab = false) {
    const token = ++artistViewReq.current;
    artistAlbumReq.current += 1;
    setArtistAlbumView(null);
    if (!keepTab) setArtistTab('songs');
    setArtistView({
      artist, songs: [], albums: [], songsTotal: 0, albumsTotal: 0,
      songsHasMore: false, albumsHasMore: false, songsLoading: true, albumsLoading: true,
      songsError: '', albumsError: '',
    });
    const [sres, ares] = await Promise.allSettled([
      window.omni.netease.artistSongs({ id: artist.id, limit: 100, offset: 0 }),
      window.omni.netease.artistAlbums({ id: artist.id, limit: 30, offset: 0 }),
    ]);
    if (token !== artistViewReq.current) return;
    setArtistView((prev) => {
      if (!prev) return prev;
      const next = { ...prev, songsLoading: false, albumsLoading: false };
      if (sres.status === 'fulfilled') {
        next.songs = sres.value.songs || [];
        next.songsTotal = Number(sres.value.total) || next.songs.length;
        next.songsHasMore = Boolean(sres.value.hasMore);
      } else { next.songsError = (sres.reason && sres.reason.message) || '加载歌手歌曲失败'; }
      if (ares.status === 'fulfilled') {
        next.albums = ares.value.albums || [];
        next.albumsTotal = Math.max(Number(ares.value.total) || 0, next.albums.length);
        next.albumsHasMore = Boolean(ares.value.hasMore);
      } else { next.albumsError = (ares.reason && ares.reason.message) || '加载歌手专辑失败'; }
      return next;
    });
  }

  async function loadMoreArtistSongs() {
    const v = artistView;
    if (!v || v.songsLoading || !v.songsHasMore) return;
    const token = artistViewReq.current;
    setArtistView((prev) => (prev ? { ...prev, songsLoading: true, songsError: '' } : prev));
    try {
      const res = await window.omni.netease.artistSongs({ id: v.artist.id, limit: 100, offset: v.songs.length });
      if (token !== artistViewReq.current) return;
      setArtistView((prev) => {
        if (!prev) return prev;
        const seen = new Set(prev.songs.map((s) => s.id)); const songs = [...prev.songs];
        for (const s of res.songs || []) if (!seen.has(s.id)) { seen.add(s.id); songs.push(s); }
        return { ...prev, songs, songsLoading: false, songsHasMore: Boolean(res.hasMore), songsTotal: Number(res.total) || prev.songsTotal };
      });
    } catch (err) {
      if (token === artistViewReq.current) {
        setArtistView((prev) => (prev ? { ...prev, songsLoading: false, songsError: err.message || '加载更多歌曲失败' } : prev));
        toast && toast(err.message || '加载更多歌曲失败', 'error');
      }
    }
  }

  async function loadMoreArtistAlbums() {
    const v = artistView;
    if (!v || v.albumsLoading || !v.albumsHasMore) return;
    const token = artistViewReq.current;
    setArtistView((prev) => (prev ? { ...prev, albumsLoading: true, albumsError: '' } : prev));
    try {
      const res = await window.omni.netease.artistAlbums({ id: v.artist.id, limit: 30, offset: v.albums.length });
      if (token !== artistViewReq.current) return;
      setArtistView((prev) => {
        if (!prev) return prev;
        const seen = new Set(prev.albums.map((a) => a.id)); const albums = [...prev.albums];
        for (const a of res.albums || []) if (!seen.has(a.id)) { seen.add(a.id); albums.push(a); }
        return { ...prev, albums, albumsLoading: false, albumsHasMore: Boolean(res.hasMore), albumsTotal: Math.max(Number(res.total) || 0, albums.length) };
      });
    } catch (err) {
      if (token === artistViewReq.current) {
        setArtistView((prev) => (prev ? { ...prev, albumsLoading: false, albumsError: err.message || '加载更多专辑失败' } : prev));
        toast && toast(err.message || '加载更多专辑失败', 'error');
      }
    }
  }

  async function openArtistAlbum(album) {
    const token = ++artistAlbumReq.current;
    setArtistAlbumView({ album, songs: [], songsTotal: Number(album.trackCount) || 0, loading: true, error: '' });
    try {
      const res = await window.omni.netease.albumDetails(album.id);
      if (token !== artistAlbumReq.current) return;
      setArtistAlbumView({ album: res.album || album, songs: res.songs || [], songsTotal: Number(res.album && res.album.trackCount) || (res.songs || []).length, loading: false, error: '' });
    } catch (err) {
      if (token === artistAlbumReq.current) {
        setArtistAlbumView({ album, songs: [], songsTotal: 0, loading: false, error: err.message || '加载专辑歌曲失败' });
        toast && toast(err.message || '加载专辑歌曲失败', 'error');
      }
    }
  }

  async function openAlbum(album) {
    const token = ++albumViewReq.current;
    setAlbumView({ album, songs: [], songsTotal: Number(album.trackCount) || 0, loading: true, error: '' });
    try {
      const res = await window.omni.netease.albumDetails(album.id);
      if (token !== albumViewReq.current) return;
      setAlbumView({ album: res.album || album, songs: res.songs || [], songsTotal: Number(res.album && res.album.trackCount) || (res.songs || []).length, loading: false, error: '' });
    } catch (err) {
      if (token === albumViewReq.current) {
        setAlbumView({ album, songs: [], songsTotal: 0, loading: false, error: err.message || '加载专辑歌曲失败' });
        toast && toast(err.message || '加载专辑歌曲失败', 'error');
      }
    }
  }

  function toggleSong(id) {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(id)) next.delete(id); else {
        const s = listSongs.find((x) => x.id === id);
        if (s) next.set(id, s);
      }
      return next;
    });
  }

  function toggleAllOnList(checked) {
    setSelected((prev) => {
      const next = new Map(prev);
      for (const s of listSongs) {
        if (checked) next.set(s.id, s); else next.delete(s.id);
      }
      return next;
    });
  }

  function removeSelected(id) {
    setSelected((prev) => { const next = new Map(prev); next.delete(id); return next; });
  }

  async function handleLoginSuccess(sess, profile) {
    setLoginOpen(false);
    try {
      const s = (sess && sess.loggedIn) ? sess : await window.omni.netease.session({ refresh: true });
      setSession(s);
      if (s.loggedIn) {
        setUserView(null); setUserPlaylist(null); setUserLoading(false);
        toast && toast(`登录成功${profile?.nickname ? `，欢迎 ${profile.nickname}` : ''}`, 'success');
        setSessionLoading(false);
        await fetchPlaylistsAndOpen(s);
      }
    } catch (err) {
      toast && toast(err.message || '刷新账号信息失败', 'error');
    }
  }

  async function confirmLogout() {
    setLogoutBusy(true);
    try {
      const s = await window.omni.netease.logout();
      setSession(s);
      setPlaylists([]); setActiveId(null); setTracks([]); setTracksTotal(0); setTracksError('');
      tracksOwnerRef.current = null;
      setUserView(null); setUserPlaylist(null); setUserLoading(false); setPlaylistQuery('');
      resetArtistAlbumState(); setScopeMode('song'); setSearchInput(''); setSearchTerm('');
      setSelected(new Map());
      setLogoutConfirm(false);
      toast && toast('已退出网易云账号', 'info');
    } catch (err) {
      toast && toast(err.message || '退出登录失败', 'error');
    } finally { setLogoutBusy(false); }
  }

  async function beginDownload(list) {
    if (!list || !list.length) { toast && toast('请先勾选想要下载的歌曲', 'info'); return; }
    try {
      await window.omni.netease.downloadStart(list.map((s) => ({
        id: s.id, name: s.name, artist: s.artist, album: s.album, durationMs: s.durationMs, cover: s.cover,
      })));
      setDlHiddenId(null);
    } catch (err) {
      toast && toast(err.message || '无法开始下载', 'error');
    }
  }

  function retryFailedDownloads() {
    const failed = Object.values(downloadState?.items || {}).filter((x) => x.status === 'failed');
    if (!failed.length) return;
    beginDownload(failed);
  }

  function handleDownloadCancel() {
    if (!downloadState) return;
    window.omni.netease.downloadCancel(downloadState.jobId).catch((err) => toast && toast(err.message || '取消失败', 'error'));
  }

  function handleOpenDownloadDir() {
    const success = Object.values(downloadState?.items || {}).find((x) => x.status === 'success' && x.outputPath);
    if (success) onOpenOutput(success.outputPath);
    else onOpenDir();
  }

  function handlePlayDownload(item) {
    player.onPlay({
      path: item.outputPath,
      title: item.name,
      artist: item.artist,
      cover: item.cover,
    });
  }

  const dlSummary = summarizeState(downloadState);
  const showDlStrip = downloadState && downloadState.jobId && ['running', 'completed', 'cancelled'].includes(downloadState.status) && dlHiddenId !== downloadState.jobId;
  const dlPct = Math.round((downloadState?.progress || 0) * 100);
  const scopeSearchLoading = scopeMode === 'user' ? userLoading
    : scopeMode === 'artist' ? artistSearch.loading
      : scopeMode === 'album' ? albumSearch.loading : searchLoading;

  function renderArtistSearch() {
    const s = artistSearch;
    return (
      <div className="nm-subview artist-search-view">
        <div className="nm-title-row">
          <div className="nm-title-copy">
            <div className="nm-kicker"><User size={13} /> 歌手搜索结果</div>
            <div className="nm-title-line">
              <h2 className="nm-title">“{s.term}”</h2>
              <span className="nm-count">{s.loading && !s.items.length ? '搜索中…' : `共 ${s.total} 位歌手`}</span>
            </div>
          </div>
          <div className="nm-title-actions"><span className="nm-subview-hint">点开歌手查看歌曲与专辑</span></div>
        </div>
        {s.loading && !s.items.length ? <div className="nm-sub-loading"><Spinner size={20} /> 正在搜索歌手…</div> : null}
        {s.error && !s.items.length ? (
          <div className="nm-empty">
            <div className="nm-empty-icon is-error"><AlertCircle size={26} /></div>
            <div className="nm-empty-title">搜索歌手没有完成</div>
            <div className="nm-empty-text">{s.error}</div>
            <button type="button" className="btn btn-soft btn-sm" onClick={() => runArtistSearch(s.term, false)}><RefreshCw size={14} /> 重试</button>
          </div>
        ) : null}
        {!s.loading && !s.error && s.items.length === 0 ? (
          <div className="nm-empty">
            <div className="nm-empty-icon"><User size={26} /></div>
            <div className="nm-empty-title">没有找到 “{s.term}” 的相关歌手</div>
            <div className="nm-empty-text">换一个关键词试试，或者检查一下歌手名拼写。</div>
          </div>
        ) : null}
        {s.items.length > 0 ? <ArtistCards artists={s.items} onOpen={openArtist} /> : null}
        {s.items.length > 0 && s.hasMore ? (
          <div className="list-foot"><button type="button" className="btn btn-soft btn-sm" onClick={() => runArtistSearch(s.term, true)} disabled={s.loading}><ChevronDown size={15} /> 加载更多歌手</button></div>
        ) : null}
      </div>
    );
  }

  function renderAlbumSearch() {
    const s = albumSearch;
    return (
      <div className="nm-subview album-search-view">
        <div className="nm-title-row">
          <div className="nm-title-copy">
            <div className="nm-kicker"><Disc3 size={13} /> 专辑搜索结果</div>
            <div className="nm-title-line">
              <h2 className="nm-title">“{s.term}”</h2>
              <span className="nm-count">{s.loading && !s.items.length ? '搜索中…' : `共 ${s.total} 张专辑`}</span>
            </div>
          </div>
          <div className="nm-title-actions"><span className="nm-subview-hint">点开专辑查看歌曲</span></div>
        </div>
        {s.loading && !s.items.length ? <div className="nm-sub-loading"><Spinner size={20} /> 正在搜索专辑…</div> : null}
        {s.error && !s.items.length ? (
          <div className="nm-empty">
            <div className="nm-empty-icon is-error"><AlertCircle size={26} /></div>
            <div className="nm-empty-title">搜索专辑没有完成</div>
            <div className="nm-empty-text">{s.error}</div>
            <button type="button" className="btn btn-soft btn-sm" onClick={() => runAlbumSearch(s.term, false)}><RefreshCw size={14} /> 重试</button>
          </div>
        ) : null}
        {!s.loading && !s.error && s.items.length === 0 ? (
          <div className="nm-empty">
            <div className="nm-empty-icon"><Disc3 size={26} /></div>
            <div className="nm-empty-title">没有找到 “{s.term}” 的相关专辑</div>
            <div className="nm-empty-text">换一个关键词试试，或者检查一下专辑名拼写。</div>
          </div>
        ) : null}
        {s.items.length > 0 ? <AlbumCards albums={s.items} onOpen={openAlbum} /> : null}
        {s.items.length > 0 && s.hasMore ? (
          <div className="list-foot"><button type="button" className="btn btn-soft btn-sm" onClick={() => runAlbumSearch(s.term, true)} disabled={s.loading}><ChevronDown size={15} /> 加载更多专辑</button></div>
        ) : null}
      </div>
    );
  }

  function renderArtistView() {
    const v = artistView;
    if (!v) return null;
    const a = v.artist;
    return (
      <div className="nm-subview artist-detail-view">
        <div className="nm-title-row">
          <div className="nm-title-copy">
            <div className="nm-kicker"><button type="button" className="nm-back-link" onClick={() => setArtistView(null)}><ArrowLeft size={12} /> 返回歌手搜索</button> 歌手主页</div>
            <div className="artist-detail-head">
              <Cover src={a.cover} size={58} radius={29} alt="" />
              <div className="artist-detail-copy">
                <h2 className="nm-title">{a.name}</h2>
                <div className="artist-detail-meta">
                  {a.alias ? `${a.alias} · ` : ''}{v.songsTotal || a.musicSize || 0} 首歌曲 · {v.albumsTotal || a.albumSize || 0} 张专辑
                </div>
              </div>
            </div>
          </div>
          <div className="nm-title-actions">
            {artistTab === 'songs' && listSongs.length > 0 ? (
              <>
                <CheckBox checked={allOnListSelected} indeterminate={someOnListSelected} onChange={toggleAllOnList} ariaLabel="全选当前歌曲" />
                <span className="nm-select-all" onClick={() => toggleAllOnList(!allOnListSelected)}>全选当前列表</span>
              </>
            ) : null}
          </div>
        </div>
        <div className="artist-detail-tabs" role="tablist" aria-label="歌手内容分类">
          <button type="button" role="tab" aria-selected={artistTab === 'songs'} className={cx('artist-detail-tab', artistTab === 'songs' && 'is-active')} onClick={() => setArtistTab('songs')}>
            <Music2 size={15} /> 歌曲 <b>{v.songsTotal || a.musicSize || 0}</b>
          </button>
          <button type="button" role="tab" aria-selected={artistTab === 'albums'} className={cx('artist-detail-tab', artistTab === 'albums' && 'is-active')} onClick={() => setArtistTab('albums')}>
            <Disc3 size={15} /> 专辑 <b>{v.albumsTotal || a.albumSize || 0}</b>
          </button>
          <span className="artist-detail-tab-hint">{artistTab === 'songs' ? '点「专辑」查看这位歌手的专辑；点开专辑再看歌曲' : '点开任意专辑查看曲目'}</span>
        </div>
        {artistTab === 'songs' ? (
          <>
            <SongTable
              songs={listSongs} loading={Boolean(v.songsLoading)} error={v.songsError || ''}
              onRetry={() => openArtist(a, true)} selected={selected} onToggle={toggleSong} localMatches={localMatches}
              emptyTitle="这位歌手暂时没有可显示的歌曲" emptyText="可以换一位歌手，或稍后再试。"
            />
            {v.songsHasMore ? (
              <div className="list-foot"><button type="button" className="btn btn-soft btn-sm" onClick={loadMoreArtistSongs} disabled={v.songsLoading}><ChevronDown size={15} /> 加载更多歌曲</button></div>
            ) : null}
          </>
        ) : (
          <>
            {v.albumsLoading && v.albums.length === 0 ? <div className="nm-sub-loading"><Spinner size={18} /> 正在读取专辑…</div> : null}
            {v.albumsError && v.albums.length === 0 ? (
              <div className="nm-empty"><div className="nm-empty-icon is-error"><AlertCircle size={24} /></div><div className="nm-empty-title">加载歌手专辑失败</div><div className="nm-empty-text">{v.albumsError}</div><button type="button" className="btn btn-soft btn-sm" onClick={() => openArtist(a, true)}><RefreshCw size={14} /> 重试</button></div>
            ) : null}
            {v.albums.length > 0 ? <AlbumCards albums={v.albums} onOpen={openArtistAlbum} /> : null}
            {!v.albumsLoading && !v.albumsError && v.albums.length === 0 ? (
              <div className="nm-empty"><div className="nm-empty-icon"><Disc3 size={26} /></div><div className="nm-empty-title">没有找到这位歌手的专辑</div><div className="nm-empty-text">可以切换回「歌曲」继续浏览。</div></div>
            ) : null}
            {v.albums.length > 0 && v.albumsHasMore ? (
              <div className="list-foot"><button type="button" className="btn btn-soft btn-sm" onClick={loadMoreArtistAlbums} disabled={v.albumsLoading}><ChevronDown size={15} /> 加载更多专辑</button></div>
            ) : null}
          </>
        )}
      </div>
    );
  }

  function renderAlbumDetail(v, { onBack, backLabel, onRetry }) {
    if (!v) return null;
    const a = v.album;
    const year = a.publishTime ? new Date(a.publishTime).getFullYear() : '';
    return (
      <div className="nm-subview album-detail-view">
        <div className="nm-title-row">
          <div className="nm-title-copy">
            <div className="nm-kicker"><button type="button" className="nm-back-link" onClick={onBack}><ArrowLeft size={12} /> {backLabel}</button> 专辑</div>
            <div className="album-detail-head">
              <Cover src={a.cover} size={80} radius={14} alt="" />
              <div className="artist-detail-copy">
                <h2 className="nm-title">{a.name}</h2>
                <div className="artist-detail-meta">
                  {a.artist || '未知歌手'}{year ? ` · ${year} 年` : ''}{a.type ? ` · ${a.type}` : ''} · {v.songsTotal || a.trackCount || listSongs.length} 首歌曲
                </div>
              </div>
            </div>
          </div>
          <div className="nm-title-actions">
            {listSongs.length > 0 ? (
              <>
                <CheckBox checked={allOnListSelected} indeterminate={someOnListSelected} onChange={toggleAllOnList} ariaLabel="全选当前歌曲" />
                <span className="nm-select-all" onClick={() => toggleAllOnList(!allOnListSelected)}>全选当前列表</span>
              </>
            ) : null}
          </div>
        </div>
        <SongTable
          songs={listSongs} loading={Boolean(v.loading)} error={v.error || ''} onRetry={onRetry}
          selected={selected} onToggle={toggleSong} localMatches={localMatches}
          emptyTitle="这张专辑暂时没有可显示的歌曲" emptyText="可以换一张专辑，或稍后再试。"
        />
      </div>
    );
  }

  return (
    <div className="page netease-page">
      <header className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">发现与下载</div>
          <h1>网易云音乐</h1>
          <p>搜索歌曲，或登录后从你的歌单里挑歌下载。实际音质与可用性取决于你的账号权益。</p>
        </div>
        <div className="page-head-actions">
          {sessionLoading ? (
            <div className="account-chip is-loading"><Spinner size={16} /><span>正在连接…</span></div>
          ) : loggedIn ? (
            <div className="account-chip">
              <div className="account-avatar">
                {session.profile?.avatarUrl ? <img src={session.profile.avatarUrl} alt="" referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.style.display = 'none'; }} /> : <Music2 size={17} />}
              </div>
              <div className="account-info">
                <div className="account-name">{session.profile?.nickname || '网易云用户'}</div>
                <div className="account-sub">{session.profile?.vipLabel || (session.note ? '状态待确认' : '已登录')}</div>
              </div>
              {session.profile?.vipLabel ? <span className="vip-chip"><Sparkles size={11} />{session.profile.vipLabel}</span> : null}
              <button type="button" className="icon-btn icon-btn-sm account-logout" onClick={() => setLogoutConfirm(true)} aria-label="退出登录" title="退出登录"><LogOut size={15} /></button>
            </div>
          ) : (
            <div className="account-chip is-guest">
              <span className="guest-dot" />
              <span className="account-name">未登录</span>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setLoginOpen(true)}><QrCode size={14} /> 扫码登录</button>
            </div>
          )}
        </div>
      </header>

      {showDlStrip ? (
        dlRunning ? (
          <div className="job-strip is-running dl-strip" role="status">
            <div className="job-strip-icon"><Spinner size={18} /></div>
            <div className="job-strip-main">
              <div className="job-strip-line">
                <span className="job-strip-title">{downloadState.cancelling ? '正在取消下载…' : '正在下载歌曲'}</span>
                <span className="job-strip-meta">{dlSummary.finished} / {downloadState.total} 首 · {dlPct}%</span>
              </div>
              <ProgressBar value={downloadState.progress || 0} height={6} />
            </div>
            <button type="button" className="btn btn-soft btn-sm" onClick={() => setReportOpen(true)}><FileText size={14} /> 任务详情</button>
            <button type="button" className="btn btn-ghost-danger btn-sm" onClick={handleDownloadCancel} disabled={downloadState.cancelling}>
              <X size={14} /> {downloadState.cancelling ? '正在取消…' : '取消下载'}
            </button>
          </div>
        ) : (
          <div className={cx('job-strip is-done dl-strip', (dlSummary.failed === 0 && dlSummary.cancelled === 0) ? 'is-good' : 'has-issues')} role="status">
            <div className="job-strip-icon">{dlSummary.failed === 0 && dlSummary.cancelled === 0 ? <CheckCircle2 size={19} /> : <AlertCircle size={19} />}</div>
            <div className="job-strip-main">
              <div className="job-strip-line">
                <span className="job-strip-title">{downloadState.status === 'cancelled' ? '下载已取消' : dlSummary.failed === 0 ? '下载完成' : '下载完成，有歌曲未能成功'}</span>
                <span className="job-strip-meta">{formatElapsed((downloadState.finishedAt || Date.now()) - (downloadState.startedAt || Date.now()))}</span>
              </div>
              <div className="job-strip-counts">
                <span className="count-ok">成功 {dlSummary.success}</span>
                {dlSummary.failed ? <span className="count-fail">失败 {dlSummary.failed}</span> : null}
                {dlSummary.skipped ? <span className="count-skip">跳过 {dlSummary.skipped}</span> : null}
                {dlSummary.cancelled ? <span className="count-cancel">取消 {dlSummary.cancelled}</span> : null}
              </div>
            </div>
            <button type="button" className="btn btn-soft btn-sm" onClick={() => setReportOpen(true)}><FileText size={14} /> 详情</button>
            {dlSummary.success > 0 ? <button type="button" className="btn btn-soft btn-sm" onClick={handleOpenDownloadDir}><FolderOpen size={14} /> 打开位置</button> : null}
            {dlSummary.failed > 0 ? <button type="button" className="btn btn-primary btn-sm" onClick={retryFailedDownloads}><RotateCcw size={14} /> 重试失败（{dlSummary.failed}）</button> : null}
            <button type="button" className="icon-btn icon-btn-sm" aria-label="收起结果" title="收起" onClick={() => setDlHiddenId(downloadState.jobId)}><X size={15} /></button>
          </div>
        )
      ) : null}

      <div className="netease-layout">
        <aside className="glass netease-side">
          <div className="ns-head">
            <span>我的歌单</span>
            <span className="ns-count">{loggedIn ? playlists.length : '—'}</span>
          </div>
          <div className="ns-scroll">
            {sessionLoading || playlistsLoading ? (
              <div className="ns-loading"><Spinner size={16} /> 正在读取歌单…</div>
            ) : !loggedIn ? (
              <div className="ns-guest">
                <div className="ns-guest-icon"><Headphones size={24} /></div>
                <div className="ns-guest-title">登录后同步你的歌单</div>
                <div className="ns-guest-text">我喜欢的音乐、收藏和创建的歌单都会出现在这里。</div>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => setLoginOpen(true)}><QrCode size={14} /> 扫码登录</button>
              </div>
            ) : playlists.length === 0 ? (
              <div className="ns-empty">还没有歌单，先直接搜索歌曲吧。</div>
            ) : (
              playlists.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={cx('playlist-item', activeId === p.id && !inSearch && !userView && !userPlaylist && 'is-active')}
                  onClick={() => openPlaylist(p)}
                  title={p.name}
                >
                  <Cover src={p.cover} size={40} radius={11} alt="" />
                  <span className="playlist-copy">
                    <span className="playlist-name">{p.name}</span>
                    <span className="playlist-meta">{p.trackCount} 首{p.specialType === 5 ? ' · 我喜欢的音乐' : p.subscribed ? ' · 收藏' : ''}</span>
                  </span>
                </button>
              ))
            )}
          </div>
          {loggedIn ? (
            <button type="button" className="ns-refresh" onClick={() => fetchPlaylistsAndOpen(session)} disabled={playlistsLoading}>
              <RefreshCw size={13} /> 刷新歌单
            </button>
          ) : (
            <div className="ns-guest-note"><ShieldCheck size={13} /><span>不登录也可以直接搜索歌曲</span></div>
          )}
        </aside>

        <section className="glass netease-main">
          <div className="nm-top">
            <form className="search-form" onSubmit={handleSearchSubmit}>
              <select
                className="search-scope"
                value={scopeMode}
                onChange={(e) => switchScope(e.target.value)}
                aria-label="搜索类型"
              >
                <option value="song">歌曲</option>
                <option value="artist">歌手</option>
                <option value="album">专辑</option>
                <option value="user">用户 ID</option>
              </select>
              <Search size={18} className="search-ico" />
              <input
                className="search-input"
                type="text"
                placeholder={scopeMode === 'user' ? '输入网易云用户数字 ID 或粘贴主页链接…'
                  : scopeMode === 'artist' ? '搜索歌手名字…'
                    : scopeMode === 'album' ? '搜索专辑名字…' : '搜索歌曲、歌手或专辑…'}
                value={searchInput}
                onChange={handleSearchInput}
                spellCheck={false}
                aria-label={scopeMode === 'user' ? '搜索网易云用户 ID' : scopeMode === 'artist' ? '搜索网易云歌手' : scopeMode === 'album' ? '搜索网易云专辑' : '搜索网易云音乐歌曲'}
              />
              {searchInput ? (
                <button type="button" className="search-clear" onClick={() => {
                  if (scopeMode === 'user') { setSearchInput(''); userReq.current += 1; setUserLoading(false); backToMyMusic(); }
                  else if (scopeMode === 'artist' || scopeMode === 'album') { setSearchInput(''); resetArtistAlbumState(); }
                  else clearSearch();
                }} aria-label="清空搜索"><X size={15} /></button>
              ) : null}
              <button type="submit" className="search-submit" disabled={!searchInput.trim() || scopeSearchLoading}>
                {scopeSearchLoading ? <Spinner size={15} /> : scopeMode === 'user' ? '查用户' : '搜索'}
              </button>
            </form>
          </div>

          {viewMode === 'user-loading' ? (
            <div className="user-view">
              <div className="nm-empty user-loading">
                <div className="nm-empty-icon"><Spinner size={26} /></div>
                <div className="nm-empty-title">正在查找这个用户…</div>
                <div className="nm-empty-text">正在获取公开资料与歌单。</div>
              </div>
            </div>
          ) : viewMode === 'user' ? (
            <UserOverview userView={userView} onOpenPlaylist={openUserPlaylist} onBackMine={backToMyMusic} />
          ) : viewMode === 'artist-search' ? (
            renderArtistSearch()
          ) : viewMode === 'artist' ? (
            renderArtistView()
          ) : viewMode === 'artist-album' ? (
            renderAlbumDetail(artistAlbumView, {
              onBack: () => setArtistAlbumView(null), backLabel: '返回歌手',
              onRetry: () => openArtistAlbum(artistAlbumView.album),
            })
          ) : viewMode === 'album-search' ? (
            renderAlbumSearch()
          ) : viewMode === 'album' ? (
            renderAlbumDetail(albumView, {
              onBack: () => setAlbumView(null), backLabel: '返回专辑搜索',
              onRetry: () => openAlbum(albumView.album),
            })
          ) : (
            <>
              <div className="nm-title-row">
                <div className="nm-title-copy">
                  <div className="nm-kicker">
                    {userPlaylist && userView ? (
                      <button type="button" className="nm-back-link" onClick={backToUserOverview}><ArrowLeft size={12} /> 返回 {userView.profile?.nickname || '用户'} 的歌单</button>
                    ) : null}
                    {inSearch ? <><Search size={13} /> 搜索结果</> : currentPlaylist ? <>{userPlaylist ? '公开歌单' : activePlaylist?.subscribed ? '收藏的歌单' : '我的歌单'}</> : <><Music2 size={13} /> 网易云音乐</>}
                  </div>
                  <div className="nm-title-line">
                    <h2 className="nm-title">{inSearch ? `“${searchTerm}”` : currentPlaylist?.name || '挑一首想听的歌'}</h2>
                    <span className="nm-count">
                      {inSearch ? (searchLoading && !searchResults.length ? '搜索中…' : `共 ${searchTotal} 首`)
                        : currentPlaylist ? (playlistFilter
                          ? (playlistLoadingAll ? '正在加载完整歌单…' : `匹配 ${listSongs.length} 首 · 共 ${tracksTotal || currentPlaylist.trackCount} 首`)
                          : (tracksLoading && !tracks.length ? '加载中…' : `共 ${tracksTotal || currentPlaylist.trackCount} 首 · 已显示 ${tracks.length} 首`))
                          : ''}
                    </span>
                    {listSongs.length > 0 && library?.tracks?.length ? (
                      <>
                        {localOwnedCount > 0 ? <span className="nm-local-stat is-owned" title="按歌名 + 歌手 + 时长与本地曲库匹配"><CheckCircle2 size={12} /> 本地已有 {localOwnedCount}</span> : null}
                        {localSuspectedCount > 0 ? <span className="nm-local-stat is-suspect" title="歌名相同但歌手或时长不完全一致；悬停到行内标记可看本地路径"><AlertCircle size={12} /> 疑似 {localSuspectedCount}</span> : null}
                      </>
                    ) : null}
                  </div>
                </div>
                <div className="nm-title-actions">
                  {currentPlaylist && !inSearch && !inUserOverview ? (
                    <div className="playlist-search">
                      <Search size={13} />
                      <input
                        value={playlistQuery}
                        onChange={(e) => setPlaylistQuery(e.target.value)}
                        placeholder={`搜索当前歌单「${currentPlaylist.name}」…`}
                        aria-label="在当前歌单中搜索"
                        spellCheck={false}
                      />
                      {playlistQuery ? <button type="button" onClick={() => setPlaylistQuery('')} aria-label="清空歌单搜索"><X size={13} /></button> : null}
                    </div>
                  ) : null}
                  {listSongs.length > 0 ? (
                    <>
                      <CheckBox checked={allOnListSelected} indeterminate={someOnListSelected} onChange={toggleAllOnList} ariaLabel="全选当前歌曲" />
                      <span className="nm-select-all" onClick={() => toggleAllOnList(!allOnListSelected)}>{playlistFilter ? '全选筛选结果' : '全选当前列表'}</span>
                    </>
                  ) : null}
                </div>
              </div>

              <div className="song-table-head" role="row">
                <span />
                <span>歌曲 / 歌手</span>
                <span className="nt-col-album">专辑</span>
                <span>时长</span>
                <span>本地</span>
                <span>权益</span>
              </div>

              <div className="song-list" role="rowgroup">
                {listLoading && listSongs.length === 0 ? <SongSkeleton rows={7} /> : null}
                {!listLoading && listError ? (
                  <div className="nm-empty">
                    <div className="nm-empty-icon is-error"><AlertCircle size={26} /></div>
                    <div className="nm-empty-title">{inSearch ? '搜索没有完成' : '歌单加载失败'}</div>
                    <div className="nm-empty-text">{listError}</div>
                    <button type="button" className="btn btn-soft btn-sm" onClick={() => (inSearch ? runSearch(searchTerm) : currentPlaylist && loadPlaylist(currentPlaylist, false))}><RefreshCw size={14} /> 重试</button>
                  </div>
                ) : null}
                {!listLoading && !listError && listSongs.length === 0 ? (
                  playlistFilter ? (
                    <div className="nm-empty">
                      <div className="nm-empty-icon"><Search size={26} /></div>
                      <div className="nm-empty-title">当前歌单里没有匹配 “{playlistQuery.trim()}” 的歌曲</div>
                      <div className="nm-empty-text">歌单内搜索只查找当前这个歌单。可以换一个关键词，或清空歌单搜索。</div>
                      <button type="button" className="btn btn-soft btn-sm" onClick={() => setPlaylistQuery('')}>清空歌单搜索</button>
                    </div>
                  ) : inSearch ? (
                    <div className="nm-empty">
                      <div className="nm-empty-icon"><Search size={26} /></div>
                      <div className="nm-empty-title">没有找到 “{searchTerm}” 的相关歌曲</div>
                      <div className="nm-empty-text">换个关键词试试，或者检查一下歌名 / 歌手拼写。</div>
                    </div>
                  ) : !loggedIn ? (
                    <div className="nm-empty nm-welcome">
                      <div className="nm-welcome-art"><CloudDownload size={38} /></div>
                      <div className="nm-empty-title">搜索即用，登录更完整</div>
                      <div className="nm-empty-text">在上方搜索任意歌曲并勾选下载；登录后还能浏览你的歌单，切换到「用户 ID」可以查看其他用户的公开歌单。</div>
                      <button type="button" className="btn btn-primary" onClick={() => setLoginOpen(true)}><QrCode size={15} /> 扫码登录网易云音乐</button>
                    </div>
                  ) : currentPlaylist ? (
                    <div className="nm-empty">
                      <div className="nm-empty-icon"><ListMusic size={26} /></div>
                      <div className="nm-empty-title">这个歌单里还没有歌曲</div>
                      <div className="nm-empty-text">在网易云音乐里添加歌曲后再回来刷新吧。</div>
                    </div>
                  ) : null
                ) : null}

                {listSongs.map((song) => {
                  const match = localMatches[song.id];
                  const matchTip = match && match.matches && match.matches.length
                    ? match.matches.slice(0, 8).map((m) => `${formatFormat(m.format)}${m.confidence === 'suspected' && m.reason ? `（${m.reason}）` : ''} · ${m.path}`).join('\n')
                    : '';
                  return (
                    <div
                      key={song.id}
                      className={cx('nt-row', selected.has(song.id) && 'is-selected')}
                      role="row"
                      onClick={() => toggleSong(song.id)}
                    >
                      <div role="cell"><CheckBox checked={selected.has(song.id)} onChange={() => toggleSong(song.id)} ariaLabel={`选择 ${song.name}`} /></div>
                      <div className="nt-main" role="cell">
                        <Cover src={song.cover} size={42} radius={11} alt="" />
                        <div className="nt-copy">
                          <div className="nt-name" title={song.name}>{song.name}{song.alias ? <span className="nt-alias">{song.alias}</span> : null}</div>
                          <div className="nt-artist" title={song.artist}>{song.artist}</div>
                        </div>
                      </div>
                      <div className="nt-album nt-col-album" role="cell" title={song.album}>{song.album || '—'}</div>
                      <div className="nt-duration" role="cell">{formatDuration(song.durationMs)}</div>
                      <div className="nt-local" role="cell">
                        {match && match.status ? (
                          <span className={cx('local-pill', match.status === 'owned' ? 'is-owned' : 'is-suspected')} title={matchTip}>
                            {match.status === 'owned' ? <CheckCircle2 size={11} /> : <AlertCircle size={11} />}
                            <span className="local-label">{match.status === 'owned' ? '已有' : '疑似'}</span>
                            <span className="local-formats">{match.formats.slice(0, 4).map((f) => <em key={f}>{formatFormat(f)}</em>)}</span>
                          </span>
                        ) : <span className="local-none" title={library?.tracks?.length ? '本地曲库中暂未匹配到' : '本地曲库为空，转换或一键检索后这里会显示已有歌曲'}>—</span>}
                      </div>
                      <div className="nt-kind" role="cell">{song.kind ? <span className={`kind-chip kind-${song.kind === 'VIP' ? 'vip' : 'paid'}`}>{song.kind}</span> : <span className="nt-free">免费</span>}</div>
                    </div>
                  );
                })}
                {listLoading && listSongs.length > 0 ? <div className="list-loading"><Spinner size={15} /> {playlistLoadingAll ? '正在加载完整歌单以搜索全部歌曲…' : '正在加载更多…'}</div> : null}
              </div>

              {!listLoading && !listError && listSongs.length > 0 ? (
                <div className="list-foot">
                  {playlistFilter ? (
                    <span>已搜索整个歌单 · 匹配 {listSongs.length} / 共 {tracksTotal || currentPlaylist?.trackCount || 0} 首</span>
                  ) : listHasMore ? (
                    <button type="button" className="btn btn-soft btn-sm" onClick={loadMore}>
                      <ChevronDown size={15} /> 加载更多
                    </button>
                  ) : <span>已经到底了 · 共 {listSongs.length} 首</span>}
                </div>
              ) : null}
            </>
          )}

          <div className="netease-actionbar">
            <div className="na-left">
              <div className="na-selected">
                <span className="na-selected-num">{selected.size}</span>
                <span>首已选</span>
              </div>
              {selected.size > 0 ? (
                <>
                  <button type="button" className="btn btn-ghost btn-xs" onClick={() => setSelectedOpen(true)}><ListChecks size={13} /> 查看已选</button>
                  <button type="button" className="btn btn-ghost btn-xs" onClick={() => setSelected(new Map())}>清空</button>
                </>
              ) : null}
            </div>
            <div className="na-options">
              <label className="inline-select">
                <span>音质</span>
                <Select
                  value={settings.quality}
                  options={QUALITY_OPTIONS}
                  disabled={dlRunning}
                  ariaLabel="下载音质"
                  onChange={(v) => updateSettings({ quality: v })}
                />
              </label>
              <label className="inline-switch" title="若下载链接返回的是加密 NCM，自动将其解码成 FLAC / MP3；如果本身就是普通音频则直接保存。">
                <span>下载后自动解码</span>
                <Switch
                  checked={settings.downloadDecode}
                  disabled={dlRunning}
                  ariaLabel="下载后自动解码"
                  onChange={(v) => updateSettings({ downloadDecode: v })}
                />
              </label>
            </div>
            <button
              type="button"
              className="btn btn-primary na-start"
              disabled={selected.size === 0 || dlRunning}
              onClick={() => beginDownload(selectedList)}
              title={dlRunning ? '当前下载任务进行中' : '按账号实际可用音质下载'}
            >
              {dlRunning ? <Spinner size={16} /> : <Download size={16} />}
              {dlRunning ? '正在下载…' : `开始下载${selected.size ? ` · ${selected.size} 首` : ''}`}
            </button>
          </div>
        </section>
      </div>

      <LoginModal open={loginOpen} onClose={() => setLoginOpen(false)} onSuccess={handleLoginSuccess} toast={toast} />
      <ConfirmDialog
        open={logoutConfirm}
        title="退出网易云音乐？"
        message="退出后歌单列表将隐藏，需要重新扫码才能再次查看。已经下载到本机的歌曲不受影响。"
        confirmLabel={logoutBusy ? '退出中…' : '退出登录'}
        cancelLabel="留下"
        loading={logoutBusy}
        onCancel={() => setLogoutConfirm(false)}
        onConfirm={confirmLogout}
      />
      <SelectedSongsModal
        open={selectedOpen}
        onClose={() => setSelectedOpen(false)}
        list={selectedList}
        onRemove={removeSelected}
        onClear={() => setSelected(new Map())}
        onStart={() => beginDownload(selectedList)}
        busy={dlRunning}
      />
      <DownloadReportModal
        open={reportOpen}
        onClose={() => setReportOpen(false)}
        state={downloadState}
        onCancel={handleDownloadCancel}
        onOpenOutput={onOpenOutput}
        onOpenDir={onOpenDir}
        onPlay={handlePlayDownload}
        onRetryFailed={retryFailedDownloads}
      />
    </div>
  );
}
