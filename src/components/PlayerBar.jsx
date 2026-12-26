import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Pause, Play, X, Volume2 } from 'lucide-react';
import Cover from './Cover';
import { formatSeconds } from '../lib/format';

const PlayerBar = forwardRef(function PlayerBar({ track, onClose, onPlayingChange }, ref) {
  const audioRef = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const a = audioRef.current;
    if (!track || !a) return undefined;
    setFailed(false);
    setCurrent(0);
    setDuration((track.durationMs || 0) / 1000);
    setPlaying(false);
    a.load();
    const p = a.play();
    if (p && p.then) p.then(() => setPlaying(true)).catch(() => setPlaying(false));
    return () => { try { a.pause(); } catch { /* ignore */ } };
  }, [track && track.path]);

  useEffect(() => {
    if (onPlayingChange) onPlayingChange(playing);
  }, [playing, onPlayingChange]);

  useImperativeHandle(ref, () => ({
    toggle() {
      const a = audioRef.current;
      if (!a) return;
      if (a.paused) {
        const p = a.play();
        if (p && p.then) p.then(() => setPlaying(true)).catch(() => setPlaying(false));
      } else {
        a.pause();
        setPlaying(false);
      }
    },
    pause() { if (audioRef.current) audioRef.current.pause(); setPlaying(false); },
  }), []);

  if (!track) return null;
  const pct = duration > 0 ? Math.min(100, (current / duration) * 100) : 0;

  return (
    <div className="player-bar glass-strong" role="region" aria-label="试听播放器">
      <audio
        ref={audioRef}
        preload="metadata"
        src={window.omni.mediaUrl(track.path)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => { setPlaying(false); setCurrent(0); }}
        onTimeUpdate={(e) => setCurrent(e.currentTarget.currentTime || 0)}
        onLoadedMetadata={(e) => { const d = e.currentTarget.duration; if (Number.isFinite(d) && d > 0) setDuration(d); }}
        onError={() => { setFailed(true); setPlaying(false); }}
      />
      <Cover src={track.cover} size={46} radius={13} />
      <div className="player-meta">
        <div className="player-title">{track.title || '未知歌曲'}</div>
        <div className="player-sub">{failed ? '无法播放此文件' : (track.artist || '未知歌手')}</div>
      </div>
      <button type="button" className="player-toggle" onClick={() => {
        const a = audioRef.current;
        if (!a) return;
        if (a.paused) { const p = a.play(); if (p && p.then) p.then(() => setPlaying(true)).catch(() => {}); }
        else a.pause();
      }} aria-label={playing ? '暂停' : '播放'} title={playing ? '暂停' : '播放'}>
        {playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}
      </button>
      <div className="player-timeline">
        <span className="player-time">{formatSeconds(current)}</span>
        <input
          type="range"
          className="range-slider player-range"
          min="0"
          max={Math.max(duration, 0.01)}
          step="0.05"
          value={Math.min(current, duration || 0)}
          aria-label="播放进度"
          style={{ '--fill': `${pct}%` }}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (audioRef.current) audioRef.current.currentTime = v;
            setCurrent(v);
          }}
        />
        <span className="player-time">{formatSeconds(duration)}</span>
      </div>
      <span className="player-volume" title="正在本机试听"><Volume2 size={15} /></span>
      <button type="button" className="player-close" onClick={onClose} aria-label="关闭播放器" title="停止并关闭">
        <X size={16} />
      </button>
    </div>
  );
});

export default PlayerBar;
