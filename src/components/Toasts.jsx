import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';

export default function Toasts({ toasts, onDismiss }) {
  return (
    <div className="toast-stack" aria-live="polite">
      {toasts.map((t) => {
        const Icon = t.type === 'success' ? CheckCircle2 : t.type === 'error' ? AlertCircle : Info;
        return (
          <div key={t.id} className={`toast toast-${t.type || 'info'}`} role="status">
            <span className="toast-icon"><Icon size={18} /></span>
            <div className="toast-content">
              <div className="toast-message">{t.message}</div>
              {t.detail ? <div className="toast-detail">{t.detail}</div> : null}
            </div>
            <button type="button" className="toast-close" onClick={() => onDismiss(t.id)} aria-label="关闭提示">
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
