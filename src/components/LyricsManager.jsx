import { useCallback, useEffect, useMemo, useState } from 'react';
import { FileMusic, RefreshCw, Search, Download, CheckCircle2, AlertCircle, Info, Trash2, Link2, Sparkles, Undo2 } from 'lucide-react';
import { CheckBox, Segmented, Spinner, Badge } from './controls';
import { ConfirmDialog } from './Modal';
import LyricsFetchModal from './LyricsFetchModal';
import { cx, formatBytes } from '../lib/format';

const STATE_LABELS = { both: '外置 + 内嵌', file: '有外置歌词', embedded: '仅内嵌歌词', missing: '缺少歌词' };

export default function LyricsManager({ library, toast }) {
  const [inv, setInv] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  const [busy, setBusy] = useState('');
  const [deleteAfterEmbed, setDeleteAfterEmbed] = useState(false);
  const [fetchTargets, setFetchTargets] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [dup, setDup] = useState(null);
  const [dupBusy, setDupBusy] = useState(false);
  const [dupKeep, setDupKeep] = useState({});

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const r = await window.omni.lyrics.inventory();
      setInv(r);
      setSelected((prev) => {
        if (!prev.size) return prev;
        const alive = new Set((r.items || []).map((x) => x.key));
        let changed = false; const next = new Set();
        for (const k of prev) { if (alive.has(k)) next.add(k); else changed = true; }
        return changed ? next : prev;
      });
    } catch (err) { setError(err.message || '读取歌词状态失败'); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [library?.scannedAt, load]);

  const items = inv?.items || [];
  const stats = inv?.stats || { total: 0, file: 0, embedded: 0, both: 0, missing: 0, withLyrics: 0 };
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((it) => {
      if (filter === 'file' && !['file', 'both'].includes(it.state)) return false;
      if (filter === 'embedded' && !['embedded', 'both'].includes(it.state)) return false;
      if (filter === 'missing' && it.state !== 'missing') return false;
      if (q && !`${it.title} ${it.artist} ${it.fileName}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [items, filter, query]);
  const shown = filtered.slice(0, 300);
  const selectedItems = items.filter((it) => selected.has(it.key));
  const selectedExternalFiles = selectedItems.flatMap((it) => (it.lyricFiles || []).map((f) => f.path));
  const allFilteredSelected = filtered.length > 0 && filtered.every((it) => selected.has(it.key));
  const someFilteredSelected = filtered.some((it) => selected.has(it.key));

  function toggleOne(key, v) { setSelected((prev) => { const next = new Set(prev); if (v) next.add(key); else next.delete(key); return next; }); }
  function toggleAll(v) { setSelected((prev) => { const next = new Set(prev); for (const it of filtered) { if (v) next.add(it.key); else next.delete(it.key); } return next; }); }
  async function refreshAll() {
    if (busy) return;
    setBusy('rescan');
    try { await window.omni.library.rescan(); await load(); toast && toast('歌词状态已重新扫描', 'success'); }
    catch (err) { toast && toast(err.message || '重新扫描失败', 'error'); }
    finally { setBusy(''); }
  }
  async function embedKeys(keys) {
    if (!keys.length || busy) return;
    setBusy('embed');
    try {
      const r = await window.omni.lyrics.embed(keys, deleteAfterEmbed);
      toast && toast(`歌词嵌入完成：成功 ${r.embedded} 首${r.deletedLyrics ? `，已把 ${r.deletedLyrics} 个原 LRC 移入回收站` : ''}${r.skippedNoFile ? `，${r.skippedNoFile} 首没有 LRC` : ''}${r.skippedUnsupported ? `，${r.skippedUnsupported} 首格式不支持` : ''}${r.failed ? `，失败 ${r.failed} 首` : ''}`, r.failed ? 'error' : 'success');
      await load();
    } catch (err) { toast && toast(err.message || '嵌入歌词失败', 'error'); }
    finally { setBusy(''); }
  }
  async function clearEmbedded(keys) {
    setBusy('clear');
    try {
      const r = await window.omni.lyrics.clearEmbedded(keys);
      toast && toast(`已清除 ${r.cleared} 首歌曲的内嵌歌词${r.failed ? `，失败 ${r.failed} 首` : ''}`, r.failed ? 'error' : 'success');
      await load();
    } catch (err) { toast && toast(err.message || '清除内嵌歌词失败', 'error'); }
    finally { setBusy(''); }
  }
  async function deleteFiles(paths) {
    setBusy('delete');
    try {
      const r = await window.omni.library.trashFiles(paths);
      toast && toast(`已把 ${r.trashed.length} 个外置歌词移入回收站${r.failed.length ? `，失败 ${r.failed.length} 个` : ''}`, r.failed.length ? 'error' : 'success');
      await load(); setDup(null);
    } catch (err) { toast && toast(err.message || '删除外置歌词失败', 'error'); }
    finally { setBusy(''); }
  }
  async function runConfirm() {
    if (!confirm) return;
    const c = confirm; setConfirm(null);
    if (c.type === 'deleteFiles') await deleteFiles(c.paths);
    else if (c.type === 'clearEmbedded') await clearEmbedded(c.keys);
    else if (c.type === 'lyricDup') { await deleteFiles(c.paths); await detectDuplicates(); }
  }
  async function detectDuplicates() {
    setDupBusy(true);
    try {
      const r = await window.omni.lyrics.duplicates();
      setDup(r);
      const map = {};
      for (const g of r.groups || []) map[g.id] = g.suggestedKeepKey || (g.tracks[0] && g.tracks[0].key) || '';
      setDupKeep(map);
      toast && toast((r.groups || []).length ? `发现 ${r.groups.length} 组同一首歌内的重复歌词` : '没有同一首歌内的重复歌词（不同歌曲相同内容不算重复）', (r.groups || []).length ? 'info' : 'success');
    } catch (err) { toast && toast(err.message || '检测歌词重复失败', 'error'); }
    finally { setDupBusy(false); }
  }
  const dupGroups = dup?.groups || [];
  const dupRemoveCount = dupGroups.reduce((n, g) => n + g.tracks.filter((t) => t.key !== (dupKeep[g.id] || g.suggestedKeepKey)).length, 0);
  function cleanDup() {
    const paths = [];
    for (const g of dupGroups) { const keep = dupKeep[g.id] || g.suggestedKeepKey; for (const t of g.tracks) if (t.key !== keep) paths.push(t.path); }
    if (!paths.length) return;
    setConfirm({ type: 'lyricDup', title: `把 ${paths.length} 个未保留的重复歌词移入回收站？`, message: '只会清理同一首歌内内容完全相同的 .lrc 中你没有选择保留的版本。原文件进入 Windows 回收站，可在回收站恢复。', confirmLabel: `清理 ${paths.length} 个歌词副本`, paths });
  }

  return (
    <div className="lyrics-manager">
      <section className="glass lyrics-hero">
        <div>
          <div className="org-step-title no-border"><span><FileMusic size={15} /></span> 歌词管理</div>
          <p>统一管理本地歌曲的外置 <b>.lrc</b> 与内嵌歌词：嵌入到标签、从网易云获取歌词与翻译、删除外置歌词或清除内嵌歌词。歌词去重只比较<b>同一首歌</b>内内容相同的文件，不会再混入其它歌曲。</p>
        </div>
        <button type="button" className="btn btn-soft btn-sm" onClick={refreshAll} disabled={Boolean(busy) || loading}><RefreshCw size={14} className={busy === 'rescan' ? 'spin' : ''} /> 重新扫描歌词</button>
      </section>
      <div className="lyr-stats">
        {[['all', '全部歌曲', stats.total], ['file', '有外置歌词', stats.file + (stats.both || 0)], ['embedded', '已内嵌歌词', stats.embedded + (stats.both || 0)], ['missing', '缺少歌词', stats.missing]].map(([id, label, n]) => (
          <button type="button" key={id} className={cx('lyr-stat', filter === id && 'is-active', id === 'missing' && 'is-warn')} onClick={() => setFilter(id)}>
            <b>{n}</b><span>{label}</span>
          </button>
        ))}
      </div>
      <div className="glass lyr-toolbar">
        <div className="lyr-search"><Search size={14} /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索歌名 / 歌手 / 文件名…" /></div>
        <CheckBox checked={allFilteredSelected} indeterminate={!allFilteredSelected && someFilteredSelected} onChange={toggleAll} ariaLabel="全选当前筛选结果的全部歌曲" />
        <span className="lyr-select-count">当前匹配 {filtered.length} 首（显示前 {shown.length} 首）· 已选 {selectedItems.length} 首</span>
        <div className="lyr-bulk">
          <label className="lyr-embed-opt"><CheckBox checked={deleteAfterEmbed} onChange={setDeleteAfterEmbed} ariaLabel="嵌入后删除原LRC" /><span>嵌入后把原 .lrc 移入回收站</span></label>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => embedKeys(selectedItems.filter((it) => it.mainLyricPath).map((it) => it.key))} disabled={!selectedItems.some((it) => it.mainLyricPath) || Boolean(busy)}>{busy === 'embed' ? <Spinner size={14} /> : <Link2 size={14} />} 嵌入所选歌词</button>
          <button type="button" className="btn btn-soft btn-sm" onClick={() => setFetchTargets(selectedItems)} disabled={!selectedItems.length || Boolean(busy)}><Download size={14} /> 网易云获取歌词（{selectedItems.length}）</button>
          <button type="button" className="btn btn-soft btn-sm" onClick={() => setConfirm({ type: 'deleteFiles', title: `把 ${selectedExternalFiles.length} 个外置歌词移入回收站？`, message: '只删除所选歌曲同目录或「歌词」子文件夹下的 .lrc 歌词文件；不会删除歌曲音频，也不会清除内嵌歌词。文件可在 Windows 回收站恢复。', confirmLabel: `删除外置歌词（${selectedExternalFiles.length} 个）`, paths: selectedExternalFiles })} disabled={!selectedExternalFiles.length || Boolean(busy)}><Trash2 size={14} /> 删除外置歌词</button>
          <button type="button" className="btn btn-soft btn-sm" onClick={() => setConfirm({ type: 'clearEmbedded', title: `清除所选 ${selectedItems.length} 首歌曲的内嵌歌词？`, message: '只清除 FLAC / MP3 文件标签中的内嵌歌词，外置 .lrc 文件和音频本身不受影响。', confirmLabel: `清除内嵌歌词（${selectedItems.length} 首）`, keys: selectedItems.map((it) => it.key) })} disabled={!selectedItems.some((it) => it.editable) || Boolean(busy)}><Undo2 size={14} /> 清除内嵌歌词</button>
        </div>
      </div>
      {error ? <div className="org-error"><AlertCircle size={15} /><span>{error}</span></div> : null}
      {loading && !inv ? <div className="lib-loading glass"><Spinner size={22} /> 正在读取歌词状态…</div> : null}
      {inv ? (
        <div className="lyr-list">
          {shown.map((it) => (
            <div key={it.key} className={cx('lyr-row glass', selected.has(it.key) && 'is-selected')}>
              <CheckBox checked={selected.has(it.key)} onChange={(v) => toggleOne(it.key, v)} ariaLabel={`选择 ${it.fileName}`} />
              <div className="lyr-main">
                <div className="lyr-title"><b>{it.title}</b><span>{it.artist || '未知歌手'} · {it.fileName}</span></div>
                <div className="lyr-files">{it.lyricFiles.length ? it.lyricFiles.map((f) => f.fileName).join(' / ') : '（没有外置 .lrc 文件）'}{it.editable ? '' : ' · 该格式暂不支持写入内嵌歌词'}</div>
              </div>
              <Badge tone={it.state === 'file' ? 'green' : it.state === 'both' ? 'blue' : it.state === 'embedded' ? 'violet' : 'amber'}>{it.state === 'missing' && !it.editable ? '缺少外置歌词（格式不支持内嵌）' : STATE_LABELS[it.state]}</Badge>
              <div className="lyr-row-actions">
                {it.mainLyricPath && it.editable ? <button type="button" className="btn btn-ghost btn-xs" onClick={() => embedKeys([it.key])} disabled={Boolean(busy)}><Link2 size={12} /> 嵌入</button> : null}
                <button type="button" className="btn btn-ghost btn-xs" onClick={() => setFetchTargets([it])} disabled={Boolean(busy)}><Download size={12} /> 获取歌词</button>
                {it.lyricFiles.length ? <button type="button" className="btn btn-ghost btn-xs is-danger" onClick={() => setConfirm({ type: 'deleteFiles', title: `把「${it.title}」的外置歌词移入回收站？`, message: '只删除该歌曲的外置 .lrc 歌词文件，不会删除音频，也不会清除内嵌歌词。', confirmLabel: `删除 ${it.lyricFiles.length} 个歌词文件`, paths: it.lyricFiles.map((f) => f.path) })} disabled={Boolean(busy)}><Trash2 size={12} /> 删外置</button> : null}
              </div>
            </div>
          ))}
          {filtered.length === 0 ? <div className="lib-empty is-small glass"><div className="lib-empty-art"><FileMusic size={28} /></div><h3>{items.length ? '没有符合条件的歌曲' : '曲库中还没有歌曲'}</h3><p>{items.length ? '换一个筛选条件或清空搜索词。' : '先在转换页添加音乐文件夹或手动添加曲库来源。'}</p></div> : null}
          {filtered.length > shown.length ? <div className="lyr-more">为保持界面流畅，这里只渲染前 {shown.length} 首；上方「全选」会选中当前筛选结果的全部 {filtered.length} 首，不受显示数量限制。</div> : null}
        </div>
      ) : null}
      <section className="glass lyrics-dup-panel">
        <div className="lyrics-dup-head">
          <div><b>歌词去重</b><span>只把同一首歌（歌名 + 歌手 + 时长相同）的多个 .lrc 且内容完全一致视为重复；不同歌曲即使歌词内容一样也不会列在一起。</span></div>
          <button type="button" className="btn btn-soft btn-sm" onClick={detectDuplicates} disabled={dupBusy || Boolean(busy)}>{dupBusy ? <Spinner size={14} /> : <Sparkles size={14} />} {dupBusy ? '正在检测…' : '检测歌词重复'}</button>
        </div>
        {dup ? (
          dupGroups.length ? (
            <div className="lyrics-dup-list">
              {dupGroups.map((g) => (
                <div key={g.id} className="lyrics-dup-group">
                  <div className="lyrics-dup-title"><b>{g.title}</b><span>{g.tracks.length} 个同内容 .lrc（同一首歌）</span></div>
                  {g.tracks.map((t) => {
                    const keep = (dupKeep[g.id] || g.suggestedKeepKey) === t.key;
                    return (
                      <label key={t.key} className={cx('lyrics-dup-row', keep && 'is-keep')}>
                        <input type="radio" name={`lyrkeep-${g.id}`} checked={keep} onChange={() => setDupKeep((p) => ({ ...p, [g.id]: t.key }))} />
                        <span>{t.fileName}</span><em>{t.path}</em><b>{formatBytes(t.size)}</b>
                      </label>
                    );
                  })}
                </div>
              ))}
              <div className="lyrics-dup-actions"><button type="button" className="btn btn-ghost-danger btn-sm" onClick={cleanDup} disabled={!dupRemoveCount || Boolean(busy)}><Trash2 size={14} /> 清理未保留的歌词副本（{dupRemoveCount} 个）</button></div>
            </div>
          ) : <div className="lyrics-dup-empty"><CheckCircle2 size={16} /> 已检查 {dup.scannedLyrics} 个歌词文件，没有发现同一首歌内的重复歌词。</div>
        ) : null}
      </section>
      {confirm ? <ConfirmDialog open={Boolean(confirm)} tone="danger" title={confirm.title} message={confirm.message} confirmLabel={confirm.confirmLabel} cancelLabel="取消" loading={Boolean(busy)} onConfirm={runConfirm} onCancel={() => setConfirm(null)} /> : null}
      <LyricsFetchModal open={Boolean(fetchTargets)} targets={fetchTargets || []} onClose={() => setFetchTargets(null)} toast={toast} onDone={async () => { await load(); }} />
    </div>
  );
}
