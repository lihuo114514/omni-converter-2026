import { useEffect, useState } from 'react';
import {
  Settings2, SlidersHorizontal, CloudDownload, Palette, Info, FolderOpen, ShieldCheck,
  ArrowLeftRight, RefreshCw, Database, Music2, Sparkles, CircleHelp, Gauge, FileText,
  MonitorSmartphone, LockKeyhole, RotateCcw, Heart,
} from 'lucide-react';
import { Switch, Segmented, Select, Stepper } from '../components/controls';
import { ConfirmDialog } from '../components/Modal';
import { cx, formatBytes } from '../lib/format';

const CONFLICT_OPTIONS = [
  { value: 'rename', label: '自动改名（推荐）' },
  { value: 'skip', label: '跳过已存在的文件' },
  { value: 'overwrite', label: '覆盖已有文件' },
];
const LYRICS_OPTIONS = [
  { value: 'copy', label: '复制到音频旁（推荐）' },
  { value: 'embed', label: '内嵌到音频标签' },
  { value: 'both', label: '复制并内嵌' },
  { value: 'off', label: '不处理歌词' },
];
const QUALITY_OPTIONS = [
  { value: 'lossless', label: '无损优先（推荐）' },
  { value: 'hires', label: 'Hi-Res 优先' },
  { value: 'exhigh', label: '极高 · 320K' },
  { value: 'higher', label: '较高 · 192K' },
  { value: 'standard', label: '标准 · 128K' },
];
const THEME_OPTIONS = [
  { id: 'xp', name: 'XP 经典', tag: '蓝绿 · 复古 · 经典', desc: '还原 Windows XP Luna 时代的蓝色标题栏、绿色开始按钮、米灰面板与凸起按钮。新用户默认主题。' },
  { id: 'light-glass', name: '浅色玻璃', tag: '圆润 · 浅色 · 毛玻璃', desc: '蓝紫浅色玻璃，柔和光斑与圆角卡片。' },
  { id: 'dark-glass', name: '深色玻璃', tag: '圆润 · 深色 · 毛玻璃', desc: '深色半透明界面，适合夜间使用。' },
  { id: 'paper', name: '纸白极简', tag: '简约 · 浅色 · 扁平', desc: '暖白纸面、细线边框与小圆角，衬线标题。' },
  { id: 'blueprint', name: '几何蓝墨', tag: '几何 · 硬边 · 网格', desc: '浅蓝网格底、深蓝直角边框与错位硬阴影。' },
  { id: 'warm-matte', name: '暖灰哑光', tag: '温润 · 哑光 · 柔和', desc: '暖沙色哑光底、陶土色强调与圆润卡片。' },
];

function SettingsCard({ icon: Icon, tone = 'blue', title, subtitle, children, className = '' }) {
  return (
    <section className={cx('glass settings-card', className)}>
      <div className="sc-head">
        <span className={`sc-icon tone-${tone}`}><Icon size={18} /></span>
        <div>
          <h3 className="sc-title">{title}</h3>
          {subtitle ? <p className="sc-sub">{subtitle}</p> : null}
        </div>
      </div>
      <div className="sc-body">{children}</div>
    </section>
  );
}

function Row({ title, desc, children, stacked = false }) {
  return (
    <div className={cx('srow', stacked && 'is-stacked')}>
      <div className="srow-copy">
        <div className="srow-title">{title}</div>
        {desc ? <div className="srow-desc">{desc}</div> : null}
      </div>
      <div className="srow-control">{children}</div>
    </div>
  );
}

function PathButton({ value, placeholder, onClick, disabled }) {
  return (
    <button type="button" className="path-picker settings-path" onClick={onClick} disabled={disabled} title={value || placeholder}>
      <FolderOpen size={14} />
      <span className={value ? '' : 'path-placeholder'}>{value || placeholder}</span>
      <span className="path-browse">更改</span>
    </button>
  );
}

export default function SettingsPage({
  settings, updateSettings, appInfo, toast, onResetSettings,
}) {
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [aiCfg, setAiCfg] = useState(null);
  const [aiBase, setAiBase] = useState('');
  const [aiModel, setAiModel] = useState('');
  const [aiKey, setAiKey] = useState('');
  const [aiSaving, setAiSaving] = useState(false);
  const [aiTesting, setAiTesting] = useState(false);
  const [aiStatus, setAiStatus] = useState('');
  const [upd, setUpd] = useState({ state: 'idle', message: '尚未检查更新', version: '', percent: 0 });
  const custom = settings.outputDirMode === 'custom';

  async function loadAiConfig() {
    try {
      const c = await window.omni.ai.getConfig();
      setAiCfg(c); setAiBase(c.baseUrl || ''); setAiModel(c.model || ''); setAiKey('');
    } catch { setAiCfg(null); }
  }
  useEffect(() => { loadAiConfig(); }, []);
  useEffect(() => {
    if (!window.omni.updater) return undefined;
    let alive = true;
    window.omni.updater.status().then((s) => { if (alive && s) setUpd(s); }).catch(() => {});
    let off = () => {};
    try { off = window.omni.updater.onStatus((s) => { if (alive) setUpd(s); }); } catch { /* ignore */ }
    return () => { alive = false; try { if (typeof off === 'function') off(); } catch { /* ignore */ } };
  }, []);
  async function checkUpdate() {
    try { setUpd((p) => ({ ...p, state: 'checking', message: '正在检查更新…' })); const s = await window.omni.updater.check(); if (s) setUpd(s); }
    catch (err) { setUpd((p) => ({ ...p, state: 'error', message: (err.message || '检查更新失败') })); }
  }
  async function downloadUpdate() {
    try { setUpd((p) => ({ ...p, state: 'downloading', message: '正在下载更新…' })); const s = await window.omni.updater.download(); if (s) setUpd(s); }
    catch (err) { setUpd((p) => ({ ...p, state: 'error', message: (err.message || '下载更新失败') })); }
  }
  async function installUpdate() {
    try { await window.omni.updater.install(); }
    catch (err) { toast && toast(err.message || '无法重启安装更新', 'error'); }
  }
  async function saveAi() {
    if (aiSaving) return;
    setAiSaving(true); setAiStatus('');
    try {
      const patch = { baseUrl: aiBase.trim(), model: aiModel.trim() };
      if (aiKey.trim()) patch.apiKey = aiKey.trim();
      const c = await window.omni.ai.updateConfig(patch);
      setAiCfg(c); setAiKey(''); setAiStatus(c.configured ? '已保存，可以使用了。' : '已保存，请把 API 地址、模型和 API Key 填完整。');
      toast && toast('AI API 设置已保存', 'success');
    } catch (err) { setAiStatus(err.message || '保存失败'); toast && toast(err.message || '保存失败', 'error'); }
    finally { setAiSaving(false); }
  }
  async function testAi() {
    if (aiTesting) return;
    setAiTesting(true); setAiStatus('正在连接 AI API…');
    try {
      const res = await window.omni.ai.test();
      setAiStatus(`连接成功${res.model ? `（${res.model}）` : ''}。`);
      toast && toast('AI API 连接成功', 'success');
    } catch (err) { setAiStatus(err.message || '连接失败'); toast && toast(err.message || '连接失败', 'error'); }
    finally { setAiTesting(false); }
  }
  async function clearAiKey() {
    try {
      const c = await window.omni.ai.updateConfig({ clearKey: true });
      setAiCfg(c); setAiKey(''); setAiStatus('已清除本机保存的 API Key。');
      toast && toast('已清除 AI API Key', 'info');
    } catch (err) { toast && toast(err.message || '清除失败', 'error'); }
  }

  async function pickDir(field, extra = {}) {
    try {
      const dir = await window.omni.dialog.pickDirectory();
      if (dir) await updateSettings({ [field]: dir, ...extra });
    } catch (err) { toast && toast(err.message || '选择目录失败', 'error'); }
  }

  async function doReset() {
    setResetting(true);
    try {
      if (onResetSettings) await onResetSettings();
      setResetOpen(false);
      toast && toast('已恢复为默认设置', 'success');
    } catch (err) {
      toast && toast(err.message || '重置设置失败', 'error');
    } finally { setResetting(false); }
  }

  async function openDataDir() {
    try { await window.omni.app.openDataDir(); } catch (err) { toast && toast(err.message || '无法打开目录', 'error'); }
  }

  return (
    <div className="page settings-page">
      <header className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow">按你的习惯来</div>
          <h1>设置</h1>
          <p>调整默认行为：修改会自动保存在本机，下次打开依然生效。</p>
        </div>
        <div className="page-head-actions">
          <span className="autosave-pill"><span className="autosave-dot" /> 自动保存</span>
        </div>
      </header>

      <div className="settings-scroll">
        <SettingsCard icon={Palette} tone="violet" title="主题预设" subtitle="每套主题不只是换颜色：圆角、边框、字体气质与阴影也会一起变化。选择后立即生效并自动保存。" className="theme-settings-card">
          <div className="theme-grid">
            {THEME_OPTIONS.map((t) => (
              <button
                key={t.id}
                type="button"
                className={cx('theme-card', settings.theme === t.id && 'is-active')}
                onClick={() => updateSettings({ theme: t.id })}
                title={t.desc}
              >
                <span className={`theme-swatch swatch-${t.id}`}>
                  <i className="ts-side" />
                  <i className="ts-bar ts-bar-a" />
                  <i className="ts-bar ts-bar-b" />
                  <i className="ts-dot" />
                </span>
                <span className="theme-card-text">
                  <span className="theme-card-name">{t.name}{settings.theme === t.id ? <em>当前</em> : null}</span>
                  <span className="theme-card-tag">{t.tag}</span>
                </span>
              </button>
            ))}
          </div>
        </SettingsCard>
        <div className="settings-grid">
          <div className="settings-col">
            <SettingsCard icon={SlidersHorizontal} tone="blue" title="转换偏好" subtitle="NCM 解密时使用的默认选项，转换页里也能单独调整。">
              <Row title="默认输出位置" desc={custom ? '转换后的 FLAC / MP3 会存入下面的文件夹。' : '每首歌的 FLAC / MP3 会保存在原 NCM 旁边。'} stacked>
                <div className="srow-stack">
                  <Segmented
                    options={[{ value: 'source', label: '原目录' }, { value: 'custom', label: '自定义目录' }]}
                    value={settings.outputDirMode}
                    onChange={(v) => updateSettings({ outputDirMode: v })}
                  />
                  {custom ? <PathButton value={settings.customOutputDir} placeholder="点击选择输出目录…" onClick={() => pickDir('customOutputDir', { outputDirMode: 'custom' })} /> : null}
                </div>
              </Row>
              <Row title="保留原 NCM 文件" desc={settings.keepOriginal ? '仅新增可播放音频，源文件保持不动。' : '转换成功后，将原 NCM 移入系统回收站（可恢复）。'}>
                <Switch checked={settings.keepOriginal} onChange={(v) => updateSettings({ keepOriginal: v })} ariaLabel="默认保留原 NCM 文件" />
              </Row>
              <Row title="同名文件" desc="输出目录里已经有同名音频时的处理方式。">
                <Select value={settings.conflictPolicy} options={CONFLICT_OPTIONS} onChange={(v) => updateSettings({ conflictPolicy: v })} ariaLabel="同名文件处理方式" />
              </Row>
              <Row title="歌词 .lrc" desc="同目录下同名歌词文件的默认处理方式。">
                <Select value={settings.lyricsMode} options={LYRICS_OPTIONS} onChange={(v) => updateSettings({ lyricsMode: v })} ariaLabel="歌词处理方式" />
              </Row>
              <Row title="并行转换数" desc="同时解密的歌曲数量，1–8 路。机械硬盘建议 2–3 路。">
                <Stepper value={settings.concurrency} min={1} max={8} onChange={(v) => updateSettings({ concurrency: v })} suffix=" 路" />
              </Row>
              <Row title="音乐筛选最短时长" desc="本地曲库与自动检索时，低于此时长的普通音频会被当作提示音、录音等短音频跳过（NCM 不受此限制）。">
                <Select
                  value={Number(settings.minMusicDurationSec) || 60}
                  options={[30, 45, 60, 90, 120, 180, 300].map((s) => ({ value: s, label: `${s} 秒` }))}
                  onChange={(v) => updateSettings({ minMusicDurationSec: Number(v) })}
                  ariaLabel="音乐筛选最短时长"
                />
              </Row>
            </SettingsCard>

            <SettingsCard icon={CloudDownload} tone="violet" title="网易云下载" subtitle="音质以登录账号的实际权益为准；没有权益的歌曲不会下载试听片段。">
              <Row title="下载保存位置" desc="下载完成的 FLAC / MP3（或未解码的 NCM）会放在这里。" stacked>
                <div className="srow-stack">
                  <PathButton value={settings.downloadDir} placeholder="点击选择下载目录…" onClick={() => pickDir('downloadDir')} />
                </div>
              </Row>
              <Row title="优先音质" desc="实际返回音质可能因账号权益或歌曲版权而降低，任务详情会如实显示。">
                <Select value={settings.quality} options={QUALITY_OPTIONS} onChange={(v) => updateSettings({ quality: v })} ariaLabel="默认下载音质" />
              </Row>
              <Row title="下载后自动解码" desc="若下载到加密 NCM，自动还原为可播放的 FLAC / MP3；关闭则保留 .ncm 原文件。">
                <Switch checked={settings.downloadDecode} onChange={(v) => updateSettings({ downloadDecode: v })} ariaLabel="下载后自动解码" />
              </Row>
              <Row title="并行下载数" desc="同时下载的歌曲数量，建议保持 2 路，避免被服务器限速。">
                <Stepper value={settings.downloadConcurrency} min={1} max={4} onChange={(v) => updateSettings({ downloadConcurrency: v })} suffix=" 路" />
              </Row>
            </SettingsCard>
          </div>

          <div className="settings-col">
            <SettingsCard icon={Sparkles} tone="violet" title="AI 歌曲信息补全" subtitle="由每位使用者绑定自己的 OpenAI 兼容 API 账户；费用由该 API 账户承担，不使用开发者账户。">
              <div className="ai-config-form">
                <div className="ai-config-head">
                  <span className={cx('ai-config-badge', aiCfg && aiCfg.configured && 'is-ready')}>{aiCfg && aiCfg.configured ? '已配置' : '未配置'}</span>
                  <span>API Key 用 Windows 系统加密保存在本机，不会写进设置、历史或日志。</span>
                </div>
                <label className="field ai-field">
                  <span className="field-label">API 地址（OpenAI 兼容）</span>
                  <input className="text-input" value={aiBase} onChange={(e) => setAiBase(e.target.value)} placeholder="例如 https://api.deepseek.com 或 https://api.openai.com/v1" spellCheck={false} />
                </label>
                <label className="field ai-field">
                  <span className="field-label">模型名</span>
                  <input className="text-input" value={aiModel} onChange={(e) => setAiModel(e.target.value)} placeholder="例如 deepseek-flash 或你所用服务的模型名" spellCheck={false} />
                </label>
                <label className="field ai-field">
                  <span className="field-label">API Key</span>
                  <input className="text-input" type="password" value={aiKey} onChange={(e) => setAiKey(e.target.value)} placeholder={aiCfg && aiCfg.hasKey ? '已保存（留空保持不变）' : '输入你自己的 API Key'} autoComplete="off" spellCheck={false} />
                </label>
                <div className="ai-config-note">
                  <span>实际请求地址：{aiCfg && aiCfg.endpoint ? aiCfg.endpoint : '（填写 API 地址后自动拼接 /chat/completions）'}</span>
                  <span>功能仅发送歌名、歌手、专辑、时长，不上传音频与文件路径；本地 feat. 解析不调用 API，重复内容有缓存，拿不准的才请你确认。</span>
                </div>
                {aiStatus ? <div className="ai-config-status">{aiStatus}</div> : null}
                <div className="ai-config-actions">
                  <button type="button" className="btn btn-primary btn-sm" onClick={saveAi} disabled={aiSaving || (!aiBase.trim() && !aiCfg?.hasKey)}>{aiSaving ? <RefreshCw size={14} className="spin" /> : <ShieldCheck size={14} />} 保存 AI 设置</button>
                  <button type="button" className="btn btn-soft btn-sm" onClick={testAi} disabled={aiTesting || aiSaving || !aiCfg?.configured}>{aiTesting ? <RefreshCw size={14} className="spin" /> : <RefreshCw size={14} />} 测试连接</button>
                  {aiCfg && aiCfg.hasKey ? <button type="button" className="btn btn-ghost-danger btn-sm" onClick={clearAiKey}>清除 API Key</button> : null}
                </div>
              </div>
            </SettingsCard>

            <SettingsCard icon={CloudDownload} tone="blue" title="自动更新（GitHub Releases）" subtitle="检查新版本由你手动触发或启动后静默检查；发现新版后询问，不会未经你确认就安装。">
              <div className="ai-config-form">
                <div className="ai-config-note"><span>更新来源：GitHub Releases（lihuo114514/omni-converter-2026）。当前版本 v{appInfo?.version || '1.3.2'}。下载安装包不包含你的设置、曲库或 API Key。</span></div>
                <div className="ai-config-status">{upd?.message || '尚未检查更新'}{upd?.state === 'downloading' ? `（${Math.round(upd.percent || 0)}%）` : ''}</div>
                <div className="ai-config-actions">
                  <button type="button" className="btn btn-soft btn-sm" onClick={checkUpdate} disabled={upd?.state === 'checking' || upd?.state === 'downloading'}><RefreshCw size={14} className={upd?.state === 'checking' ? 'spin' : ''} /> 检查更新</button>
                  {upd?.state === 'available' ? <button type="button" className="btn btn-primary btn-sm" onClick={downloadUpdate}>下载更新 v{upd.version}</button> : null}
                  {upd?.state === 'downloaded' ? <button type="button" className="btn btn-primary btn-sm" onClick={installUpdate}>重启并安装 v{upd.version || ''}</button> : null}
                </div>
              </div>
            </SettingsCard>

            <SettingsCard icon={Palette} tone="pink" title="外观与数据" subtitle="主题、动态效果与本地数据。">
              <Row title="动态光斑背景" desc="仅对玻璃主题生效；关闭后背景光斑保持静止，可减少显卡占用。">
                <Switch checked={settings.animatedBackground} onChange={(v) => updateSettings({ animatedBackground: v })} ariaLabel="动态光斑背景" />
              </Row>
              <Row title="数据保存目录" desc="设置、历史、登录状态与封面缓存都只存在本机这个目录。" stacked>
                <div className="srow-stack">
                  <div className="path-picker settings-path is-static" title={appInfo?.userData || ''}>
                    <Database size={14} /><span>{appInfo?.userData || '读取中…'}</span>
                  </div>
                  <div className="srow-buttons">
                    <button type="button" className="btn btn-soft btn-sm" onClick={openDataDir}><FolderOpen size={14} /> 打开数据目录</button>
                    <button type="button" className="btn btn-ghost-danger btn-sm" onClick={() => setResetOpen(true)}><RotateCcw size={14} /> 恢复默认设置</button>
                  </div>
                </div>
              </Row>
            </SettingsCard>

            <SettingsCard icon={Info} tone="cyan" title="关于" subtitle="万能格式转换至尊王 V1.3.2 绿色专业版 简体中文专业增强版">
              <div className="about-brand">
                <div className="about-logo"><ArrowLeftRight size={26} /></div>
                <div>
                  <div className="about-name">万能格式转换<span>至尊王</span></div>
                  <div className="about-ver">V1.3.2 绿色专业版 · 简体中文专业增强版 · 版本 {appInfo?.version || '1.3.2'}</div>
                </div>
              </div>
              <p className="about-desc">
                一个专注本地音乐整理的小工具：把网易云加密的 <b>.ncm</b> 原样还原成 FLAC / MP3，也可以把歌单里的歌下载回来。解密、写标签、导出歌词全部在这台电脑上完成，不上传文件。
              </p>
              <div className="about-grid">
                <div className="about-fact"><ShieldCheck size={15} /><div><b>本地优先</b><span>解密与标签处理不联网</span></div></div>
                <div className="about-fact"><Music2 size={15} /><div><b>原格式直出</b><span>仅解密，不重新编码</span></div></div>
                <div className="about-fact"><FileText size={15} /><div><b>标签与歌词</b><span>歌名、歌手、封面、LRC</span></div></div>
                <div className="about-fact"><LockKeyhole size={15} /><div><b>凭证只在本机</b><span>Cookie 经系统加密保存</span></div></div>
              </div>
              <div className="about-tech">
                <span>Electron {appInfo?.electron || '—'}</span>
                <span>Node {appInfo?.node || '—'}</span>
                <span>NCM 解密算法参考 ncmdump 1.5.1（MIT）</span>
              </div>
              <p className="about-disclaimer">请仅转换与下载你有权使用的音乐文件。软件与网易云音乐官方无关，“网易云音乐”为其权利人商标。</p>
            </SettingsCard>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={resetOpen}
        title="恢复默认设置？"
        message="输出目录、歌词处理、并发数、下载偏好和外观选项都会回到初始值。历史记录、已下载的歌曲和登录状态不会被删除。"
        confirmLabel={resetting ? '恢复中…' : '恢复默认'}
        cancelLabel="取消"
        loading={resetting}
        onConfirm={doReset}
        onCancel={() => setResetOpen(false)}
      />
    </div>
  );
}
