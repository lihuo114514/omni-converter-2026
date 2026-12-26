export function cx(...parts) {
  return parts.filter(Boolean).join(' ');
}

export function formatBytes(bytes, digits = 1) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  const fixed = value >= 100 ? 0 : value >= 10 ? 1 : digits;
  return `${value.toFixed(fixed)} ${units[i]}`;
}

export function formatDuration(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '--:--';
  const total = Math.round(n / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatSeconds(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n < 0) return '0:00';
  const total = Math.floor(n);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export function formatElapsed(ms) {
  const n = Number(ms) || 0;
  if (n < 1000) return `${Math.max(0, Math.round(n))} ms`;
  if (n < 60000) return `${(n / 1000).toFixed(1)} 秒`;
  const m = Math.floor(n / 60000);
  const s = Math.round((n % 60000) / 1000);
  return `${m} 分 ${s} 秒`;
}

export function formatDateTime(ts) {
  const d = new Date(Number(ts) || Date.now());
  const now = new Date();
  const pad = (v) => String(v).padStart(2, '0');
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return `今天 ${hm}`;
  const y = new Date(now.getTime() - 24 * 3600 * 1000);
  if (d.toDateString() === y.toDateString()) return `昨天 ${hm}`;
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

export function formatClock(ts) {
  const d = new Date(Number(ts) || Date.now());
  const pad = (v) => String(v).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatFormat(format) {
  const f = String(format || '').toLowerCase();
  if (f === 'flac') return 'FLAC';
  if (f === 'mp3') return 'MP3';
  if (f === 'ncm') return 'NCM';
  if (f === 'm4a' || f === 'aac') return 'M4A';
  if (f === 'wav') return 'WAV';
  if (f === 'ogg') return 'OGG';
  return f ? f.toUpperCase() : '未知';
}

export function formatTone(format) {
  const f = String(format || '').toLowerCase();
  if (f === 'flac') return 'flac';
  if (f === 'mp3') return 'mp3';
  if (f === 'ncm') return 'ncm';
  if (f === 'wav' || f === 'ogg' || f === 'm4a' || f === 'aac') return 'other';
  return 'unknown';
}

export function sampleRateText(sr) {
  const n = Number(sr) || 0;
  if (!n) return '';
  const v = n / 1000;
  return `${Number.isInteger(v) ? v : v.toFixed(1)} kHz`;
}

export function audioSpecText(audio, fallbackFormat) {
  const parts = [];
  if (audio) {
    if (audio.container === 'flac') parts.push('无损 FLAC');
    else if (audio.container === 'mp3') {
      const kbps = audio.bitrate ? Math.round(audio.bitrate / 1000) : 0;
      parts.push(kbps ? `MP3 · ${kbps} kbps` : 'MP3');
    }
    if (audio.bitsPerSample) parts.push(`${audio.bitsPerSample}-bit`);
    if (audio.sampleRate) parts.push(sampleRateText(audio.sampleRate));
  } else if (fallbackFormat) {
    parts.push(formatFormat(fallbackFormat));
  }
  return parts.join(' / ');
}

export function qualityText(level) {
  switch (level) {
    case 'standard': return '标准 · 128K';
    case 'higher': return '较高 · 192K';
    case 'exhigh': return '极高 · 320K';
    case 'lossless': return '无损优先';
    case 'hires': return 'Hi-Res 优先';
    default: return level || '';
  }
}

export function statusLabel(status) {
  switch (status) {
    case 'queued': return '等待中';
    case 'working': return '处理中';
    case 'success': return '已完成';
    case 'failed': return '失败';
    case 'skipped': return '已跳过';
    case 'cancelled': return '已取消';
    default: return '';
  }
}

export function stageLabel(stage, status) {
  if (status === 'failed') return '失败';
  if (status === 'success') return '已完成';
  if (status === 'skipped') return '已跳过';
  if (status === 'cancelled') return '已取消';
  switch (stage) {
    case 'queued': return '等待中';
    case 'reading': return '读取信息';
    case 'decrypting': return '解密中';
    case 'tagging': return '写入标签';
    case 'finalizing': return '整理输出';
    case 'resolving': return '获取链接';
    case 'downloading': return '下载中';
    case 'processing': return '解码中';
    default: return '处理中';
  }
}
