import { useEffect, useState } from 'react';
import { BellRing, FolderOpen, CheckCircle2, AlertCircle } from 'lucide-react';
import { Modal, ModalHeader } from './Modal';
import { CheckBox, Spinner } from './controls';

/**
 * One aggregated prompt for all newly discovered encrypted files. The watcher
 * coalesces filesystem events so moving 20 files produces a single dialog.
 */
export default function WatcherPromptModal({ open, paths = [], busy = false, onClose, onConvert, onDismiss }) {
  const [selected, setSelected] = useState({});
  useEffect(() => {
    if (!open) return;
    const next = {}; for (const p of paths) next[p] = true; setSelected(next);
  }, [open, paths]);
  if (!open) return null;
  const chosen = paths.filter((p) => selected[p]);
  return (
    <Modal open={open} onClose={busy ? () => {} : onClose} width={680} className="watcher-prompt-modal" labelledBy="watcher-prompt-title">
      <ModalHeader icon={BellRing} id="watcher-prompt-title" title="发现新的加密音乐文件"
        subtitle="这些文件是在你选择的文件夹中刚刚新增的。要现在把它们加入转换列表并开始转换吗？"
        onClose={busy ? () => {} : onClose} />
      <div className="wp-body">
        <div className="wp-summary"><FolderOpen size={15} /> 共发现 <b>{paths.length}</b> 个新文件，已合并为这一次提示（不会逐个弹窗）。</div>
        <div className="wp-list">
          {paths.slice(0, 100).map((p) => (
            <label key={p} className="wp-item" title={p}>
              <CheckBox checked={Boolean(selected[p])} onChange={(v) => setSelected((prev) => ({ ...prev, [p]: v }))} ariaLabel={`选择 ${p}`} />
              <span>{p}</span>
            </label>
          ))}
          {paths.length > 100 ? <div className="wp-more">还有 {paths.length - 100} 个文件未显示，本次会一并处理。</div> : null}
        </div>
        <div className="wp-note"><AlertCircle size={14} /> 选择「加入并转换」会沿用转换页当前的输出位置、重名策略、歌词处理和原 NCM 保留设置。转换仍可在队列中取消。</div>
        <div className="wp-footer">
          <button type="button" className="btn btn-soft" onClick={onDismiss} disabled={busy}>暂不转换</button>
          <button type="button" className="btn btn-primary" onClick={() => onConvert(chosen)} disabled={busy || chosen.length === 0}>
            {busy ? <Spinner size={15} /> : <CheckCircle2 size={16} />} {busy ? '正在加入…' : `加入并开始转换（${chosen.length} 个）`}
          </button>
        </div>
      </div>
    </Modal>
  );
}
