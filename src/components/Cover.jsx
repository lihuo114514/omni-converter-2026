import { useEffect, useState } from 'react';
import { Music2 } from 'lucide-react';
import { cx } from '../lib/format';

export default function Cover({ src, alt = '', size = 46, radius, className = '', iconRatio = 0.4 }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [src]);
  let url = '';
  if (src) {
    if (/^(https?:|data:|blob:)/i.test(src)) url = src;
    else url = window.omni.mediaUrl(src);
  }
  return (
    <div
      className={cx('cover', className)}
      style={{ width: size, height: size, borderRadius: radius ?? Math.round(size * 0.22) }}
    >
      {url && !failed ? (
        <img src={url} alt={alt} draggable={false} referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      ) : (
        <div className="cover-fallback" aria-hidden="true">
          <Music2 size={Math.max(14, Math.round(size * iconRatio))} strokeWidth={1.8} />
        </div>
      )}
    </div>
  );
}
