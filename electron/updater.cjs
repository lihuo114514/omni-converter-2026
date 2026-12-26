'use strict';

/**
 * GitHub Releases updater. The download URL is read from the app's generated
 * app-update.yml (from electron-builder publish config). Updates are never
 * installed without the user clicking "重启并安装".
 */
function createUpdater({ onStatus, app }) {
  let autoUpdater = null; let initError = '';
  try { autoUpdater = require('electron-updater').autoUpdater; } catch (err) { initError = (err && err.message) || String(err); }
  let status = { state: 'idle', message: '尚未检查更新', version: '', percent: 0 };
  function set(next) { status = { ...status, ...next }; try { if (onStatus) onStatus(status); } catch { /* ignore */ } return status; }
  if (autoUpdater) {
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.on('checking-for-update', () => set({ state: 'checking', message: '正在检查更新…' }));
    autoUpdater.on('update-available', (info) => set({ state: 'available', message: `发现新版本 v${info.version}`, version: info.version, percent: 0 }));
    autoUpdater.on('update-not-available', () => set({ state: 'not-available', message: '已经是最新版本' }));
    autoUpdater.on('download-progress', (p) => set({ state: 'downloading', message: `正在下载更新 ${Math.round(p.percent || 0)}%`, percent: Math.round(p.percent || 0) }));
    autoUpdater.on('update-downloaded', (info) => set({ state: 'downloaded', message: `v${info.version} 已下载，可以重启并安装`, version: info.version, percent: 100 }));
    autoUpdater.on('error', (err) => set({ state: 'error', message: `检查或下载更新失败：${(err && err.message) || err}`.slice(0, 300) }));
  }
  async function check() {
    if (!autoUpdater) return set({ state: 'error', message: `自动更新组件不可用：${initError}` });
    if (!app.isPackaged) return set({ state: 'dev', message: '开发模式不检查更新（打包版才会连接 GitHub Releases）' });
    try { await autoUpdater.checkForUpdates(); } catch (err) { set({ state: 'error', message: `检查更新失败：${(err && err.message) || err}`.slice(0, 300) }); }
    return status;
  }
  async function download() {
    if (!autoUpdater) throw new Error('自动更新组件不可用');
    if (status.state === 'downloading') return status;
    try { await autoUpdater.downloadUpdate(); } catch (err) { set({ state: 'error', message: `下载更新失败：${(err && err.message) || err}`.slice(0, 300) }); }
    return status;
  }
  function install() {
    if (!autoUpdater) throw new Error('自动更新组件不可用');
    if (status.state !== 'downloaded') throw new Error('更新还没有下载完成');
    autoUpdater.quitAndInstall(false, true);
    return { started: true };
  }
  return { check, download, install, status: () => status };
}

module.exports = { createUpdater };
