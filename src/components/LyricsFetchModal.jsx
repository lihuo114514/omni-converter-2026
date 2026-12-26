import { useEffect, useMemo, useState } from 'react';
import { FileMusic, Search, AlertCircle, CheckCircle2, Info, Download } from 'lucide-react';
import { Modal, ModalHeader } from './Modal';
import { CheckBox, Spinner, ProgressBar } from './controls';
import Cover from './Cover';
import { cx, formatDuration } from '../lib/format';

export default function LyricsFetchModal({ open, targets = [], onClose, toast, onDone }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [results, setResults] = useState([]);
  const [selection, setSelection] = useState({});
  const [includeTranslation, setIncludeTranslation] = useState(true);
  const [busy, setBusy] = useState(false);
  const [applyError, setApplyError] = useState('');
  const [lookupProgress, setLookupProgress] = useState({ done: 0, total: 0 });
  const [applyProgress, setApplyProgress] = useState({ done: 0, total: 0 });
  const targetKey = useMemo(() => (open ? targets.map((t) => String(t.key)).join('|') : ''), [open, targets]);
  const targetMap = useMemo(() => new Map(targets.map((t) => [String(t.key), t])), [targets]);

  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    setLoading(true); setError(''); setResults([]); setSelection({}); setApplyError(''); setIncludeTranslation(true);
    setLookupProgress({ done: 0, total: targets.length }); setApplyProgress({ done: 0, total: 0 });
    window.omni.lyrics.lookup(targets.map((t) => ({ key: t.key, title: t.title, artist: t.artist, album: t.album, fileName: t.fileName, durationMs: t.durationMs }))).then((res) => {
      if (!alive) return;
      const list = (res && res.results) || [];
      setResults(list);
      const next = {};
      for (const r of list) next[String(r.key)] = r.candidates && r.candidates.length ? String(r.candidates[0].id) : 'skip';
      setSelection(next);
    }).catch((err) => { if (alive) setError(err.message || '向网易云搜索歌词失败'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, targetKey]);

  useEffect(() => {
    if (!open || !window.omni.lyrics || typeof window.omni.lyrics.onLookupProgress !== 'function') return undefined;
    return window.omni.lyrics.onLookupProgress((p) => { if (p) setLookupProgress(p); });
  }, [open]);

  const chosen = useMemo(() => {
    const out = [];
    for (const r of results) {
      const t = targetMap.get(String(r.key)); const cid = selection[String(r.key)];
      if (!t || !cid || cid === 'skip') continue;
      const c = (r.candidates || []).find((x) => String(x.id) === String(cid));
      if (c) out.push({ target: t, candidate: c });
    }
    return out;
  }, [results, selection, targetMap]);

  async function apply() {
    if (!chosen.length || busy) return;
    setBusy(true); setApplyError(''); let ok = 0; let failed = 0; let translated = 0;
    setApplyProgress({ done: 0, total: chosen.length });
    try {
      const jobs = chosen.slice(); let nextJob = 0; let doneJobs = 0;
      const worker = async () => {
        for (;;) {
          const idx = nextJob; nextJob += 1;
          if (idx >= jobs.length) break;
          const { target, candidate } = jobs[idx];
          for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
              const r = await window.omni.lyrics.download({ trackKey: target.key, songId: candidate.id, includeTranslation, skipRescan: true });
              ok += 1; if (r && r.hasTranslation) translated += 1; break;
            } catch (err) {
              if (attempt === 1) failed += 1;
              else await new Promise((resolve) => setTimeout(resolve, 500));
            }
          }
          doneJobs += 1; setApplyProgress({ done: doneJobs, total: jobs.length });
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, jobs.length) }, () => worker()));
      if (ok > 0) await window.omni.library.rescan();
      toast && toast(`歌词下载完成：${ok} 首${translated ? `（含翻译 ${translated} 首）` : ''}${failed ? `，失败 ${failed} 首` : ''}`, failed ? 'error' : 'success');
      await onDone?.();
      if (failed) setApplyError(`有 ${failed} 首没有下载成功，可重试或换一个候选`);
      else onClose?.();
    } catch (err) { setApplyError(err.message || '下载歌词失败'); toast && toast(err.message || '下载歌词失败', 'error'); }
    finally { setBusy(false); }
  }

  if (!open) return null;
  return (
    <Modal open={open} onClose={busy ? () => {} : onClose} width={820} className="lyrics-fetch-modal" labelledBy="lyrics-fetch-title">
      <ModalHeader icon={Download} id="lyrics-fetch-title" title="从网易云获取歌词"
        subtitle="已按歌名 + 歌手搜索，已为每首选好最匹配的候选；请逐首核实，确认后保存到该歌曲同目录的「歌词」子文件夹。"
        onClose={busy ? () => {} : onClose} />
      <div className="lf-body">
        {loading ? <div className="mf-center"><Spinner size={24} /><div><b>正在向网易云搜索歌词… {lookupProgress.done || 0} / {lookupProgress.total || targets.length}</b><span>共 {targets.length} 首，正在匹配歌名和歌手；已改用更稳定的歌词搜索接口，并自动重试临时繁忙。</span><div style={{ width: 260, marginTop: 5 }}><ProgressBar value={lookupProgress.total ? lookupProgress.done / lookupProgress.total : 0} height={5} /></div></div></div> : null}
        {error ? <div className="mf-center is-error"><AlertCircle size={26} /><div><b>搜索没有完成</b><span>{error}</span></div><button type="button" className="btn btn-soft btn-sm" onClick={onClose}>关闭</button></div> : null}
        {!loading && !error ? (
          <>
            <div className="lf-options"><CheckBox checked={includeTranslation} onChange={setIncludeTranslation} ariaLabel="同时下载翻译歌词" /><span>同时下载翻译歌词（如果网易云提供，保存为 `.trans.lrc`）</span></div>
            <div className="lf-list">
              {results.map((r) => {
                const t = targetMap.get(String(r.key)); if (!t) return null;
                const chosenId = selection[String(r.key)];
                return (
                  <div key={String(r.key)} className="lf-item">
                    <div className="lf-target"><b>{t.title || t.fileName}</b><span>{t.artist || '未知歌手'} · {t.fileName}</span><span className="lf-query">搜索：{r.query}</span></div>
                    {r.error ? <div className="mf-candidate-error"><AlertCircle size={14} /> {r.error}</div> : null}
                    {!r.error && (!r.candidates || !r.candidates.length) ? <div className="mf-candidate-error"><Search size={14} /> 网易云没有搜到候选，可跳过这首。</div> : null}
                    <div className="lf-candidates">
                      {(r.candidates || []).map((c) => (
                        <label key={c.id} className={cx('mf-candidate', String(chosenId) === String(c.id) && 'is-selected')}>
                          <input type="radio" name={`lf-${r.key}`} checked={String(chosenId) === String(c.id)} onChange={() => setSelection((p) => ({ ...p, [String(r.key)]: String(c.id) }))} />
                          <Cover src={c.cover} size={34} radius={8} alt="" />
                          <span className="mf-cand-copy"><b>{c.name}</b><span>{c.artist}{c.album ? ` · ${c.album}` : ''}</span></span>
                          <span className="mf-cand-duration">{formatDuration(c.durationMs)}</span>
                          <span className="mf-radio" aria-hidden="true" />
                        </label>
                      ))}
                      <label className={cx('mf-skip', chosenId === 'skip' && 'is-selected')}>
                        <input type="radio" name={`lf-${r.key}`} checked={chosenId === 'skip' || !chosenId} onChange={() => setSelection((p) => ({ ...p, [String(r.key)]: 'skip' }))} />
                        跳过这首，不下载
                      </label>
                    </div>
                  </div>
                );
              })}
              {results.length === 0 ? <div className="mf-center"><FileMusic size={24} /><div><b>没有需要下载歌词的歌曲</b><span>请先在歌曲列表中选择歌曲。</span></div></div> : null}
            </div>
            {applyError ? <div className="mf-apply-error"><AlertCircle size={15} /> {applyError}</div> : null}
            <div className="lf-footer">
              <div className="lf-note"><Info size={14} /> 保存位置：音频同目录的「歌词」子文件夹。已有同名文件会自动加序号，不覆盖。</div>
              <div><button type="button" className="btn btn-soft" onClick={onClose} disabled={busy}>取消</button><button type="button" className="btn btn-primary" onClick={apply} disabled={busy || chosen.length === 0}>{busy ? <Spinner size={15} /> : <Download size={15} />} {busy ? `正在下载 ${applyProgress.done || 0} / ${applyProgress.total || chosen.length} 首…` : `下载并保存（${chosen.length} 首）`}</button></div>
            </div>
          </>
        ) : null}
      </div>
    </Modal>
  );
}
