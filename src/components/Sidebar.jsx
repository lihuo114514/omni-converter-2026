import {
  ArrowLeftRight, CloudDownload, History, Settings2, ShieldCheck, Sparkles, LibraryBig,
} from 'lucide-react';
import { cx } from '../lib/format';
import xpIcon from '../assets/xp-icon.png';

const navItems = [
  { id: 'convert', label: '转换', sub: 'NCM 解密', icon: ArrowLeftRight },
  { id: 'netease', label: '网易云音乐', sub: '搜索 · 歌单', icon: CloudDownload },
  { id: 'library', label: '歌曲管理', sub: '整理 · 改名 · 查重', icon: LibraryBig },
  { id: 'history', label: '历史记录', sub: '成果与排错', icon: History },
  { id: 'settings', label: '设置', sub: '偏好与关于', icon: Settings2 },
];

export default function Sidebar({ page, onNavigate, version, converting, downloading, libraryBusy }) {
  return (
    <aside className="sidebar glass">
      <div className="brand">
        <div className="brand-logo" aria-hidden="true">
          <img src={xpIcon} alt="" className="brand-icon-img" />
        </div>
        <div className="brand-text">
        <div className="brand-name">万能格式转换至尊王</div>
        <div className="brand-sub">V1.3.0 · 绿色专业版</div>
        </div>
      </div>

      <div className="sidebar-label">工作台</div>
      <nav className="nav-list" aria-label="主导航">
        {navItems.map((item) => {
          const Icon = item.icon;
          const busy = (item.id === 'convert' && converting) || (item.id === 'netease' && downloading) || (item.id === 'library' && libraryBusy);
          return (
            <button
              key={item.id}
              type="button"
              className={cx('nav-item', page === item.id && 'is-active')}
              onClick={() => onNavigate(item.id)}
              aria-current={page === item.id ? 'page' : undefined}
            >
              <span className="nav-icon"><Icon size={18} strokeWidth={2} /></span>
              <span className="nav-text">
                <span className="nav-title">{item.label}</span>
                <span className="nav-sub">{item.sub}</span>
              </span>
              {busy ? <span className="nav-live" title="任务进行中" /> : null}
            </button>
          );
        })}
      </nav>

      <div className="sidebar-spacer" />

      <div className="privacy-card">
        <div className="privacy-icon"><ShieldCheck size={18} /></div>
        <div>
          <div className="privacy-title">本机处理 · 更安心</div>
          <div className="privacy-text">歌曲解密、封面与歌词提取都在你的电脑上完成，不会上传文件。</div>
        </div>
      </div>
      <div className="sidebar-foot">
        <span>v{version || '1.2.2'}</span>
        <span className="sidebar-foot-dot">·</span>
        <span>Windows 10 / 11</span>
      </div>
    </aside>
  );
}
