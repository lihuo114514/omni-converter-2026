import { useEffect } from 'react';
import { X, AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { cx } from '../lib/format';
import { Spinner } from './controls';

export function Modal({ open, onClose, children, className = '', width = 560, labelledBy }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose && onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => { if (e.target === e.currentTarget && onClose) onClose(); }}
    >
      <div className={cx('modal-card glass-strong', className)} role="dialog" aria-modal="true" aria-labelledby={labelledBy} style={{ width }}>
        {children}
      </div>
    </div>
  );
}

export function ModalHeader({ icon: Icon, title, subtitle, onClose, id }) {
  return (
    <div className="modal-head">
      <div className="modal-head-left">
        {Icon ? <span className="modal-head-icon"><Icon size={19} /></span> : null}
        <div>
          <h3 id={id} className="modal-title">{title}</h3>
          {subtitle ? <p className="modal-sub">{subtitle}</p> : null}
        </div>
      </div>
      {onClose ? (
        <button type="button" className="icon-btn modal-close" onClick={onClose} aria-label="关闭">
          <X size={18} />
        </button>
      ) : null}
    </div>
  );
}

export function ConfirmDialog({
  open, title, message, confirmLabel = '确定', cancelLabel = '取消', tone = 'default',
  onConfirm, onCancel, loading = false, icon: Icon,
}) {
  if (!open) return null;
  const Glyph = Icon || (tone === 'danger' ? AlertTriangle : Info);
  return (
    <Modal open={open} onClose={loading ? undefined : onCancel} width={430} className="confirm-card">
      <div className="confirm-body">
        <div className={cx('confirm-icon', tone === 'danger' && 'is-danger')}>
          <Glyph size={22} />
        </div>
        <h3 className="confirm-title">{title}</h3>
        <p className="confirm-message">{message}</p>
      </div>
      <div className="confirm-actions">
        <button type="button" className="btn btn-soft" onClick={onCancel} disabled={loading}>{cancelLabel}</button>
        <button
          type="button"
          className={cx('btn', tone === 'danger' ? 'btn-danger' : 'btn-primary')}
          onClick={onConfirm}
          disabled={loading}
        >
          {loading ? <Spinner size={15} /> : null}{confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

export function SuccessIcon() { return <CheckCircle2 size={20} />; }
