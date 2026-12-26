import { useEffect, useRef } from 'react';
import {
  Check, Minus, Plus, ChevronDown, LoaderCircle,
} from 'lucide-react';
import { cx } from '../lib/format';

export function CheckBox({ checked, indeterminate = false, onChange, disabled = false, ariaLabel = '选择', className = '' }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = Boolean(indeterminate && !checked);
  }, [indeterminate, checked]);
  return (
    <label
      className={cx('check', checked && 'is-checked', indeterminate && 'is-indeterminate', disabled && 'is-disabled', className)}
      onClick={(e) => e.stopPropagation()}
    >
      <input
        ref={ref}
        type="checkbox"
        checked={Boolean(checked)}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(e) => onChange && onChange(e.target.checked)}
      />
      <span className="check-box" aria-hidden="true">
        {indeterminate && !checked ? <Minus size={13} strokeWidth={3} /> : checked ? <Check size={13} strokeWidth={3.2} /> : null}
      </span>
    </label>
  );
}

export function Switch({ checked, onChange, ariaLabel, disabled = false }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={Boolean(checked)}
      aria-label={ariaLabel}
      disabled={disabled}
      className={cx('switch', checked && 'is-on')}
      onClick={() => onChange && onChange(!checked)}
    >
      <span className="switch-knob" />
    </button>
  );
}

export function Segmented({ options, value, onChange, className = '', disabled = false }) {
  return (
    <div className={cx('segmented', className)} role="tablist">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          role="tab"
          aria-selected={value === opt.value}
          className={cx('segmented-item', value === opt.value && 'is-active')}
          disabled={disabled}
          onClick={() => onChange && onChange(opt.value)}
        >
          {opt.icon ? <opt.icon size={14} /> : null}
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export function Select({ value, options, onChange, className = '', disabled = false, ariaLabel }) {
  return (
    <div className={cx('select-wrap', className)}>
      <select
        value={value}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(e) => onChange && onChange(e.target.value)}
      >
        {options.map((opt) => (
          <option key={String(opt.value)} value={opt.value}>{opt.label}</option>
        ))}
      </select>
      <ChevronDown size={15} className="select-chevron" aria-hidden="true" />
    </div>
  );
}

export function Stepper({ value, min = 1, max = 8, onChange, disabled = false, suffix = '' }) {
  return (
    <div className={cx('stepper', disabled && 'is-disabled')}>
      <button type="button" aria-label="减少" disabled={disabled || value <= min} onClick={() => onChange && onChange(value - 1)}>
        <Minus size={13} strokeWidth={2.5} />
      </button>
      <span className="stepper-value">{value}<small>{suffix}</small></span>
      <button type="button" aria-label="增加" disabled={disabled || value >= max} onClick={() => onChange && onChange(value + 1)}>
        <Plus size={13} strokeWidth={2.5} />
      </button>
    </div>
  );
}

export function Spinner({ size = 16, className = '' }) {
  return <LoaderCircle size={size} className={cx('spin', className)} aria-hidden="true" />;
}

export function ProgressBar({ value = 0, tone = 'brand', className = '', height = 6 }) {
  const pct = Math.max(0, Math.min(100, Math.round((Number(value) || 0) * 100)));
  return (
    <div className={cx('progress', `progress-${tone}`, className)} style={{ height }} role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
      <div className="progress-fill" style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Badge({ children, tone = 'neutral', className = '', dot = false }) {
  return <span className={cx('badge', `badge-${tone}`, className)}>{dot ? <i className="badge-dot" /> : null}{children}</span>;
}
