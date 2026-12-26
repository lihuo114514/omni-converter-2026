'use strict';
const { _electron: electron } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path'); const os = require('node:os'); const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');
const installDir = path.join(root, 'upgrade-install-test-v12');
const oldSetup = path.join(__dirname, 'upgrade', 'OmniConverter2026-Setup-1.1.0.exe');
const newSetup = path.join(root, 'release', 'OmniConverter2026-Setup-1.3.0.exe');
const exe = path.join(installDir, 'OmniConverter2026.exe'); const uninstaller = path.join(installDir, 'Uninstall OmniConverter2026.exe');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-upgrade-v12-')); const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-upgrade12-out-'));
const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-upgrade12-src-')); const src = path.join(srcDir, 'Seto - luv u 2.ncm');
fs.copyFileSync(path.join(__dirname, 'fixtures', 'e2e-src', 'Seto - luv u 2.ncm'), src);
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function ps(command, timeout = 180000) { execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], { stdio: 'ignore', timeout }); }
async function install(setup) {
  ps("Start-Process -FilePath '" + setup.replace(/'/g, "''") + "' -ArgumentList '/S','/D=" + installDir + "' -Wait");
  for (let i = 0; i < 60; i += 1) { if (fs.existsSync(exe) && fs.existsSync(uninstaller)) return; await sleep(500); }
  throw new Error('installer did not produce expected executable: ' + exe);
}
async function uninstall() {
  if (fs.existsSync(uninstaller)) { try { ps("Start-Process -FilePath '" + uninstaller.replace(/'/g, "''") + "' -ArgumentList '/S' -Wait"); } catch { /* ignore */ } }
  for (let i = 0; i < 40 && fs.existsSync(exe); i += 1) await sleep(500);
}
async function waitConvert(win) {
  const t0 = Date.now();
  for (;;) { const st = await win.evaluate(() => window.omni.convert.getState()); if (st && ['completed', 'cancelled'].includes(st.status)) return st; if (Date.now() - t0 > 90000) throw new Error('convert did not finish'); await win.waitForTimeout(250); }
}
(async () => {
  assert.ok(fs.existsSync(oldSetup), 'v1.1.0 installer must be preserved'); assert.ok(fs.existsSync(newSetup), 'v1.3.0 installer must exist'); assert.equal(fs.existsSync(installDir), false);
  try {
    console.log('1) installing v1.1.0 silently...'); await install(oldSetup);
    let app = await electron.launch({ executablePath: exe, args: [], cwd: installDir, env: { ...process.env, OMNI_E2E: '1', OMNI_USER_DATA: userData }, timeout: 60000 });
    let win = await app.firstWindow({ timeout: 30000 }); win.on('pageerror', (e) => console.log('[old pageerror]', e.message)); await win.waitForSelector('.app', { timeout: 20000 });
    const oldInfo = await win.evaluate(() => window.omni.app.info()); console.log('   old installed version:', oldInfo.version); assert.equal(oldInfo.version, '1.1.0');
    await win.evaluate(({ out }) => window.omni.settings.update({ customOutputDir: out, outputDirMode: 'custom', concurrency: 2, theme: 'paper', minMusicDurationSec: 90 }), { out: outDir });
    const oldPrefs = await win.evaluate(() => window.omni.settings.get());
    assert.equal(oldPrefs.keepOriginal, true, 'v1.1 default is keepOriginal=true'); assert.equal(oldPrefs.theme, 'paper'); assert.equal(oldPrefs.minMusicDurationSec, 90);
    await win.evaluate(async (p) => window.omni.convert.start([{ key: 'upgrade-v12', sourcePath: p, title: 'luv u 2', artist: 'Seto', format: 'flac' }]), src);
    const st = await waitConvert(win); assert.equal(st.status, 'completed'); assert.equal(st.completed, 1);
    const oldHist = await win.evaluate(() => window.omni.history.list()); assert.ok(oldHist.length >= 1);
    assert.equal(fs.existsSync(src), true, 'v1.1 default keeps original NCM after success');
    assert.ok(fs.existsSync(path.join(outDir, 'Seto - luv u 2.flac')));
    console.log('   old data created: history', oldHist.length, '| settings theme=paper min=90 keepOriginal=true(default); source NCM retained');
    await app.close();

    console.log('2) installing v1.3.0 over the existing installation (no uninstall)...'); await install(newSetup);
    app = await electron.launch({ executablePath: exe, args: [], cwd: installDir, env: { ...process.env, OMNI_E2E: '1', OMNI_USER_DATA: userData }, timeout: 60000 });
    win = await app.firstWindow({ timeout: 30000 }); win.on('pageerror', (e) => console.log('[new pageerror]', (e.stack || e.message).slice(0, 500))); await win.waitForSelector('.app', { timeout: 20000 });
    const info = await win.evaluate(() => window.omni.app.info()); console.log('   new installed version:', info.version); assert.equal(info.version, '1.3.0');
    const prefs = await win.evaluate(() => window.omni.settings.get());
    console.log('   after upgrade settings:', JSON.stringify({ theme: prefs.theme, min: prefs.minMusicDurationSec, concurrency: prefs.concurrency, keepOriginal: prefs.keepOriginal, ncmPolicyVersion: prefs.ncmPolicyVersion }));
    assert.equal(prefs.theme, 'paper'); assert.equal(prefs.minMusicDurationSec, 90); assert.equal(prefs.concurrency, 2); assert.equal(prefs.customOutputDir, outDir);
    assert.equal(prefs.keepOriginal, false, 'v1.2 migrates old keepOriginal=true to remove NCM after conversion');
    assert.equal(prefs.ncmPolicyVersion, 2);
    const hist2 = await win.evaluate(() => window.omni.history.list()); assert.equal(hist2.length, oldHist.length); assert.equal(hist2[0].title, oldHist[0].title);
    const caps = await win.evaluate(() => ({ lib: typeof window.omni.library.analyzeArtists, ai: typeof window.omni.ai.getConfig, meta: typeof window.omni.metadata.applyNcm, sa: typeof window.omni.netease.searchArtists, alb: typeof window.omni.netease.searchAlbums, detail: typeof window.omni.netease.albumDetails }));
    console.log('   new APIs:', JSON.stringify(caps)); assert.ok(Object.values(caps).every((x) => x === 'function'));
    const aiCfg = await win.evaluate(() => window.omni.ai.getConfig()); assert.equal(aiCfg.configured, false); assert.equal(aiCfg.hasKey, false);
    // Manual opt-in after the one-time migration must persist.
    const after = await win.evaluate(async () => { await window.omni.settings.update({ keepOriginal: true }); return window.omni.settings.get(); });
    assert.equal(after.keepOriginal, true); assert.equal(after.ncmPolicyVersion, 2);
    console.log('   post-upgrade manual keepOriginal=true persists with migration flag, new local library API ready; history preserved =', hist2.length);
    await win.screenshot({ path: path.join(__dirname, 'shots', 'v12-30-upgraded-v12.png') });
    await app.close();
    const persisted = JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8')); assert.equal(persisted.keepOriginal, true); assert.equal(persisted.ncmPolicyVersion, 2);
    console.log('UPGRADE V12 TEST OK');
  } finally {
    await uninstall();
    console.log('cleanup: install dir exists after uninstall =', fs.existsSync(installDir));
    if (!fs.existsSync(exe)) { try { fs.rmSync(installDir, { recursive: true, force: true }); } catch {} }
    for (const d of [userData, outDir, srcDir]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
  }
})().catch((e) => { console.error('UPGRADE V12 TEST FAILED', e && e.stack || e); process.exit(1); });
