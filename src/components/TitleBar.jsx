import { useEffect, useState } from 'react';
import { ShieldCheck, Minus, Square, Copy, X } from 'lucide-react';

export default function TitleBar({ pageTitle }) {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    let alive = true;
    window.omni.window.isMaximized().then((v) => { if (alive) setMaximized(Boolean(v)); }).catch(() => {});
    const off = window.omni.window.onMaximizedChange((v) => setMaximized(Boolean(v)));
    return () => { alive = false; if (typeof off === 'function') off(); };
  }, []);
  return (
    <header className="titlebar" onDoubleClick={(e) => { if (e.target === e.currentTarget) window.omni.window.toggleMaximize().then(setMaximized).catch(() => {}); }}>
      <div className="titlebar-left">
        <span className="titlebar-app">万能格式转换至尊王 V1.3.0 绿色专业版 简体中文专业增强版</span>
        <span className="titlebar-sep" />
        <span className="titlebar-tag"><ShieldCheck size={13} /> 本地处理</span>
        {pageTitle ? <span className="titlebar-page">{pageTitle}</span> : null}
      </div>
      <div className="window-controls">
        <button type="button" className="win-btn" aria-label="最小化" title="最小化" onClick={() => window.omni.window.minimize()}>
          <Minus size={15} strokeWidth={1.8} />
        </button>
        <button
          type="button"
          className="win-btn"
          aria-label={maximized ? '还原' : '最大化'}
          title={maximized ? '还原' : '最大化'}
          onClick={() => window.omni.window.toggleMaximize().then((v) => setMaximized(Boolean(v))).catch(() => {})}
        >
          {maximized ? <Copy size={13} strokeWidth={1.8} /> : <Square size={12} strokeWidth={1.8} />}
        </button>
        <button type="button" className="win-btn win-close" aria-label="关闭" title="关闭" onClick={() => window.omni.window.close()}>
          <X size={16} strokeWidth={1.8} />
        </button>
      </div>
    </header>
  );
}
