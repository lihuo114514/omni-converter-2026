import { useEffect, useState } from 'react';
import { Sparkles, CheckCircle2, AlertCircle, RotateCcw, X, Wand2 } from 'lucide-react';
import { Modal, ModalHeader } from './Modal';
import { CheckBox, Spinner } from './controls';
import { cx } from '../lib/format';

const FIELD_LABELS = { subtitle: '副标题', releaseDate: '发行日期', genre: '流派', language: '语言', title: '歌名' };

export default function AiCompletionModal({ open, result, onClose, toast, onApplied }) {
  const [pending, setPending] = useState([]);
  const [checked, setChecked] = useState({});
  const [busy, setBusy] = useState(false);
  const [hasBackup, setHasBackup] = useState(false);
  const [done, setDone] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open || !result) return;
    setPending(result.pending || []);
    const next = {};
    for (const p of result.pending || []) next[p.key] = true;
    setChecked(next);
    setHasBackup(Boolean(result.hasBackup));
    setDone(null); setError(''); setBusy(false);
  }, [open, result]);

  if (!open || !result) return null;
  const usage = result.usage || {};
  const checkedCount = pending.filter((p) => checked[p.key]).length;

  async function applyPending() {
    const edits = pending.filter((p) => checked[p.key]).map((p) => ({
      path: p.path, fields: p.suggestion,
    }));
    if (!edits.length || busy) return;
    setBusy(true); setError('');
    try {
      const res = await window.omni.ai.applyCompletion(edits);
      if (res.hasBackup) setHasBackup(true);
      if (res.errors && res.errors.length) setError(`有 ${res.errors.length} 首没有写入：${res.errors.slice(0, 2).map((e) => e.error).join('；')}`);
      toast && toast(`已写入 ${res.applied.length} 首歌曲的信息`, res.errors && res.errors.length ? 'error' : 'success');
      const failedPaths = new Set((res.errors || []).map((e) => String(e.path || '').toLowerCase()));
      setPending((prev) => failedPaths.size ? prev.filter((p) => failedPaths.has(String(p.path || '').toLowerCase())) : []);
      setDone(`已确认写入 ${res.applied.length} 首${failedPaths.size ? `，${failedPaths.size} 首失败可重试` : ''}`);
      await onApplied?.(res);
    } catch (err) {
      setError(err.message || '确认写入失败'); toast && toast(err.message || '确认写入失败', 'error');
    } finally { setBusy(false); }
  }

  async function undo() {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const res = await window.omni.ai.undoLast();
      setHasBackup(false);
      toast && toast(`已撤销上次 AI 写入，恢复 ${res.restored} 首的原标签`, 'success');
      await onApplied?.(res);
      onClose?.();
    } catch (err) {
      setError(err.message || '撤销失败'); toast && toast(err.message || '撤销失败', 'error');
    } finally { setBusy(false); }
  }

  return (
    <Modal open={open} onClose={busy ? () => {} : onClose} width={760} className="ai-result-modal" labelledBy="ai-result-title">
      <ModalHeader icon={Sparkles} id="ai-result-title" title="AI 歌曲信息补全" subtitle="只补空白字段；高置信度已自动写入，拿不准的已列在下面等你确认。" onClose={busy ? () => {} : onClose} />
      <div className="air-body">
        <div className="air-stats">
          <div className="air-stat is-good"><b>{result.applied?.length || 0}</b><span>已自动写入</span></div>
          <div className="air-stat"><b>{pending.length}</b><span>等你确认</span></div>
          <div className="air-stat"><b>{result.skippedComplete || 0}</b><span>信息已齐</span></div>
          <div className="air-stat"><b>{result.skippedUnsupported || 0}</b><span>格式不支持</span></div>
        </div>
        <div className="air-cost">
          <span><Wand2 size={14} /> {result.model || 'AI'} · 本次实际请求 {result.usage?.total_tokens ? `${result.usage.prompt_tokens || 0} 输入 + ${result.usage.completion_tokens || 0} 输出 = ${result.usage.total_tokens} tokens` : '未消耗新 tokens'}{result.cachedCount ? ` · 缓存命中 ${result.cachedCount} 首` : ''}{result.neteaseDates ? ` · 网易云发行日期 ${result.neteaseDates} 首` : ''}</span>
          {hasBackup ? <button type="button" className="btn btn-ghost btn-xs" onClick={undo} disabled={busy}><RotateCcw size={13} /> 撤销上次 AI 写入</button> : null}
        </div>
        {result.errors && result.errors.length ? <div className="air-error"><AlertCircle size={14} /><span>{result.errors.length} 首没有返回或写入失败：{result.errors.slice(0, 2).map((e) => `${e.fileName || ''} ${e.error}`).join('；')}</span></div> : null}
        {result.skippedNoInfo > 0 ? <div className="air-error"><AlertCircle size={14} /><span>{result.skippedNoInfo} 首 AI 未能确定缺失字段（例如它不知道的发行日期）；这些文件保持原样，不是“信息已完整”。可稍后重试、换更合适的模型，或在“刷新曲库”的网易云候选中确认日期。</span></div> : null}
        {result.applied && result.applied.length > 0 && pending.length === 0 ? (
          <div className="air-all-done"><CheckCircle2 size={18} /><div><b>已完成：{result.applied.length} 首歌曲的信息已写入文件</b><span>副标题、发行日期、流派、语言会按文件格式写入对应标签；已有值未被覆盖。</span></div></div>
        ) : null}
        {done ? <div className="air-all-done"><CheckCircle2 size={18} /><div><b>{done}</b><span>可在文件标签里查看。</span></div></div> : null}
        {pending.length > 0 ? (
          <>
            <div className="air-pending-head">
              <b>这些是 AI 拿不准的字段，确认后才会写入</b>
              <span>已选 {checkedCount} / {pending.length} 首</span>
            </div>
            <div className="air-pending-list">
              {pending.map((p) => (
                <div key={p.key} className={cx('air-pending-item', !checked[p.key] && 'is-unchecked')}>
                  <CheckBox checked={Boolean(checked[p.key])} onChange={(v) => setChecked((prev) => ({ ...prev, [p.key]: v }))} ariaLabel={`选择写入 ${p.fileName}`} />
                  <div className="air-pending-main">
                    <div className="air-pending-name"><b>{p.title}</b><span>{p.artist}</span><em>{p.fileName}</em></div>
                    <div className="air-pending-fields">
                      {Object.entries(p.suggestion || {}).map(([k, v]) => (
                        <span key={k} className="air-field"><em>{FIELD_LABELS[k] || k}</em><b>{v}</b></span>
                      ))}
                    </div>
                    <div className="air-pending-reason"><AlertCircle size={12} /> {p.reason}{p.confidence !== null && p.confidence !== undefined ? ` · 置信度 ${Math.round(p.confidence * 100)}%` : ''}</div>
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : null}
        {error ? <div className="air-error"><AlertCircle size={14} /><span>{error}</span></div> : null}
        <div className="air-footer">
          <span>{pending.length ? '只写入勾选的歌曲；已有标签不会被清空。' : 'AI 只收到歌名/歌手/专辑/时长等元数据，不包含音频与文件路径。'}</span>
          <div>
            {pending.length > 0 ? <button type="button" className="btn btn-primary" disabled={busy || checkedCount === 0} onClick={applyPending}>{busy ? <Spinner size={15} /> : <CheckCircle2 size={15} />} 确认写入所选的 {checkedCount} 首</button> : null}
            <button type="button" className="btn btn-soft" onClick={onClose} disabled={busy}>关闭</button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
