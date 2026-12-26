import { useEffect, useMemo, useState } from 'react';
import {
  Sparkles, Search, RefreshCw, Music2, AlertCircle, CheckCircle2, Image as ImageIcon,
  Disc3, LoaderCircle, SkipForward, Info,
} from 'lucide-react';
import { Modal, ModalHeader } from './Modal';
import { Spinner, Badge } from './controls';
import Cover from './Cover';
import { cx, formatDuration, formatBytes } from '../lib/format';

const FIELD_LABELS = { title: '歌名', artist: '歌手', album: '专辑' };
const EMPTY_SELECTION = {};

function missingText(target) {
  const fields = Array.isArray(target.missingFields) && target.missingFields.length
    ? target.missingFields : ['title', 'artist', 'album'];
  return fields.map((f) => FIELD_LABELS[f] || f).join('、');
}

/**
 * Refresh-triggered metadata repair:
 * missing title/artist/album -> NetEase candidates -> user verifies -> apply.
 * `targets` are normalised by the caller: {id, kind:'ncm'|'audio', path/sourcePath,...}.
 */
export default function MetadataFillModal({ open, targets, onClose, toast, onApplied }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [lookup, setLookup] = useState({ results: [], total: 0, truncated: false });
  const [selection, setSelection] = useState(EMPTY_SELECTION);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState('');
  const [stage, setStage] = useState('');
  const [releaseDates, setReleaseDates] = useState({});
  const targetKey = useMemo(() => (open && Array.isArray(targets) ? targets.map((t) => `${t.id}:${t.kind}`).join('|') : ''), [open, targets]);
  const targetMap = useMemo(() => new Map((targets || []).map((t) => [String(t.id), t])), [targets]);

  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    setLoading(true); setError(''); setLookup({ results: [], total: 0, truncated: false });
    setSelection(EMPTY_SELECTION); setApplying(false); setApplyError(''); setStage('');
    window.omni.metadata.lookup(targets || []).then((res) => {
      if (!alive) return;
      setLookup(res || { results: [], total: 0, truncated: false });
      const next = {};
      for (const r of (res && res.results) || []) {
        next[String(r.id)] = r.candidates && r.candidates.length ? String(r.candidates[0].id) : 'skip';
      }
      setSelection(next);
    }).catch((err) => { if (alive) setError(err.message || '向网易云查询失败'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, targetKey]);

  const resultById = useMemo(() => new Map((lookup.results || []).map((r) => [String(r.id), r])), [lookup.results]);
  const chosen = useMemo(() => {
    const list = [];
    for (const r of lookup.results || []) {
      const target = targetMap.get(String(r.id));
      const cid = selection[String(r.id)];
      if (!target || !cid || cid === 'skip') continue;
      const c = (r.candidates || []).find((x) => String(x.id) === String(cid));
      if (c) list.push({ target, candidate: c });
    }
    return list;
  }, [lookup.results, selection, targetMap]);
  const ncmChosen = chosen.filter((x) => x.target.kind === 'ncm').length;
  const chosenSig = chosen.map((x) => `${x.target.id}:${x.candidate.id}:${x.candidate.albumId || 0}`).join('|');
  useEffect(() => {
    if (!open || !chosenSig) { setReleaseDates({}); return undefined; }
    let alive = true;
    (async () => {
      const out = {};
      for (const { target, candidate } of chosen) {
        try {
          const rr = await window.omni.metadata.releaseDate({ songId: candidate.id, albumId: candidate.albumId || 0 });
          if (rr && rr.date) out[String(target.id)] = rr.date;
        } catch { /* optional */ }
      }
      if (alive) setReleaseDates(out);
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, chosenSig]);

  async function applySelected() {
    if (!chosen.length || applying) return;
    setApplying(true); setApplyError('');
    try {
      const ncmEdits = chosen.filter((x) => x.target.kind === 'ncm').map(({ target, candidate }) => ({
        key: target.id, sourcePath: target.sourcePath, title: candidate.name, artist: candidate.artist,
        album: candidate.album, coverUrl: candidate.cover, songId: candidate.id, albumId: candidate.albumId || 0,
      }));
      const localEdits = chosen.filter((x) => x.target.kind !== 'ncm').map(({ target, candidate }) => ({
        path: target.path, title: candidate.name, artist: candidate.artist, album: candidate.album, coverUrl: candidate.cover,
        songId: candidate.id, albumId: candidate.albumId || 0,
      }));
      let ncmResult = null; let localResult = null;
      if (ncmEdits.length) {
        setStage(`正在转换 ${ncmEdits.length} 首 NCM 并写入新信息，随后把原 NCM 移入回收站…`);
        ncmResult = await window.omni.metadata.applyNcm(ncmEdits);
      }
      if (localEdits.length) {
        setStage(`正在写入 ${localEdits.length} 首本地歌曲的标签与封面…`);
        localResult = await window.omni.metadata.applyLocal(localEdits);
      }
      const ncmOk = ncmResult ? (ncmResult.details || []).filter((d) => d.status === 'success').length : 0;
      const ncmFailed = ncmResult ? (ncmResult.details || []).filter((d) => d.status !== 'success').length : 0;
      const coverMiss = ((ncmResult && ncmResult.details) || []).filter((d) => d.coverError).length
        + ((localResult && localResult.results) || []).filter((d) => d.warnings && d.warnings.some((w) => /封面/.test(w))).length;
      if (ncmOk) toast(`已转换并写入 ${ncmOk} 首 NCM 的新信息，原 NCM 已移入回收站`, ncmFailed ? 'info' : 'success');
      if (ncmFailed) toast(`有 ${ncmFailed} 首 NCM 转换失败，原 NCM 已保留，可在转换列表查看原因`, 'error');
      if (localResult && localResult.updated) toast(`已更新 ${localResult.updated} 首本地歌曲的信息${coverMiss ? `（${coverMiss} 首封面未写入）` : ''}`, coverMiss ? 'info' : 'success');
      if (localResult && localResult.failed) toast(`有 ${localResult.failed} 首本地歌曲写入失败`, 'error');
      await onApplied?.({ ncmEdits, ncmResult, localEdits, localResult });
      onClose?.();
    } catch (err) {
      setApplyError(err.message || '补全歌曲信息失败');
      toast && toast(err.message || '补全歌曲信息失败', 'error');
    } finally { setApplying(false); setStage(''); }
  }

  if (!open) return null;
  return (
    <Modal open={open} onClose={applying ? () => {} : onClose} width={860} className="meta-fill-modal" labelledBy="metadata-fill-title">
      <ModalHeader
        icon={Sparkles} id="metadata-fill-title" title="补全缺失的歌曲信息"
        subtitle="检测到本地文件缺少歌名、歌手或专辑。已向网易云搜索候选，请逐首核实；确认后才会改写。"
        onClose={applying ? () => {} : onClose}
      />
      <div className="mf-body">
        {loading ? (
          <div className="mf-center"><Spinner size={24} /><div><b>正在向网易云查询候选信息…</b><span>找出这首歌的歌名、歌手、专辑和封面。</span></div></div>
        ) : error ? (
          <div className="mf-center is-error"><AlertCircle size={26} /><div><b>查询没有完成</b><span>{error}</span></div><button type="button" className="btn btn-soft btn-sm" onClick={() => onClose?.()}>关闭</button></div>
        ) : (
          <>
            <div className="mf-summary">
              <span><Info size={14} /> 共 {lookup.total || (targets || []).length} 首信息不完整，已显示 {lookup.results.length} 首；已为你选中每首的搜索首位候选，可改选或跳过。</span>
              {lookup.truncated ? <span className="mf-truncated">还有 {Math.max(0, (lookup.total || 0) - lookup.results.length)} 首未列出，处理完后再次刷新可继续。</span> : null}
            </div>
            <div className="mf-list">
              {(lookup.results || []).map((r) => {
                const t = targetMap.get(String(r.id));
                if (!t) return null;
                const chosenId = selection[String(r.id)];
                return (
                  <div key={String(r.id)} className={cx('mf-item', chosenId === 'skip' && 'is-skipped')}>
                    <div className="mf-old">
                      <div className="mf-old-head">
                        <Badge tone="amber">缺少 {missingText(t)}</Badge>
                        <span className="mf-file" title={t.path || t.sourcePath}>{t.fileName}</span>
                        <span className="mf-query">搜索词：{r.query}</span>
                      </div>
                      <div className="mf-current">
                        {t.title || '（歌名缺失）'} <em>{t.artist || '未知歌手'}</em> <span>{t.album || '未知专辑'}</span>
                      </div>
                      {releaseDates[String(r.id)] ? <div className="mf-release">网易云发行日期：{releaseDates[String(r.id)]}（确认后写入）</div> : null}
                    </div>
                    {r.error ? <div className="mf-candidate-error"><AlertCircle size={14} /> {r.error} <span>可跳过这首，稍后重试。</span></div> : null}
                    {!r.error && (!r.candidates || r.candidates.length === 0) ? <div className="mf-candidate-error"><Search size={14} /> 网易云没有搜到候选，可跳过这首。</div> : null}
                    <div className="mf-candidates">
                      {(r.candidates || []).map((c) => (
                        <label key={c.id} className={cx('mf-candidate', String(chosenId) === String(c.id) && 'is-selected')}>
                          <input type="radio" name={`mf-${r.id}`} checked={String(chosenId) === String(c.id)} onChange={() => setSelection((p) => ({ ...p, [String(r.id)]: String(c.id) }))} />
                          <Cover src={c.cover} size={38} radius={9} alt="" />
                          <span className="mf-cand-copy">
                            <b>{c.name}</b>
                            <span>{c.artist}{c.album ? ` · ${c.album}` : ''}</span>
                          </span>
                          <span className="mf-cand-duration">{formatDuration(c.durationMs)}</span>
                          <span className="mf-radio" aria-hidden="true" />
                        </label>
                      ))}
                      <label className={cx('mf-skip', chosenId === 'skip' && 'is-selected')}>
                        <input type="radio" name={`mf-${r.id}`} checked={chosenId === 'skip' || !chosenId} onChange={() => setSelection((p) => ({ ...p, [String(r.id)]: 'skip' }))} />
                        <SkipForward size={13} /> 跳过这首，不改信息
                      </label>
                    </div>
                  </div>
                );
              })}
              {(lookup.results || []).length === 0 ? <div className="mf-center"><CheckCircle2 size={24} /><div><b>没有需要补全的候选</b><span>可能搜索没有返回结果，关闭后可以稍后再试。</span></div></div> : null}
            </div>
            {applyError ? <div className="mf-apply-error"><AlertCircle size={15} /> {applyError}</div> : null}
            {applying ? <div className="mf-stage"><Spinner size={16} /> {stage || '正在写入信息…'}</div> : null}
            <div className="mf-footer">
              <div className="mf-footer-note">
                {ncmChosen > 0 ? <>其中 <b>{ncmChosen} 首 NCM</b> 会按当前转换设置自动转成可播放格式并写入新信息，随后原 NCM 移入回收站。</> : <>本地音频会直接写入标签和封面，不修改文件名。</>}
              </div>
              <div className="mf-footer-actions">
                <button type="button" className="btn btn-soft" onClick={onClose} disabled={applying}>取消</button>
                <button type="button" className="btn btn-primary" onClick={applySelected} disabled={applying || chosen.length === 0}>
                  {applying ? <Spinner size={15} /> : <CheckCircle2 size={16} />} {applying ? '正在应用…' : `确认应用所选（${chosen.length} 首）`}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
