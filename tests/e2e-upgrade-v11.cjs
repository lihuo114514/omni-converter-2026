'use strict';
const { _electron: electron } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path'); const os = require('node:os');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');
const installDir = path.join(root, 'upgrade-install-test');
const oldSetup = path.join(__dirname, 'upgrade', 'OmniConverter2026-Setup-1.0.0.exe');
const newSetup = path.join(root, 'release', 'OmniConverter2026-Setup-1.1.0.exe');
const exe = path.join(installDir, 'OmniConverter2026.exe');
const uninstaller = path.join(installDir, 'Uninstall OmniConverter2026.exe');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-upgrade-v11-'));
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-upgrade-out-'));
const srcOriginal = path.join(__dirname, 'fixtures', 'e2e-src', 'Seto - luv u 2.ncm');
const testSrcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-upgrade-src-'));
const src = path.join(testSrcDir, 'Seto - luv u 2.ncm');
fs.copyFileSync(srcOriginal, src);
function ps(command, timeout = 180000) { execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], { stdio: 'ignore', timeout }); }
function install(setup) {
  ps("Start-Process -FilePath '" + setup.replace(/'/g, "''") + "' -ArgumentList '/S','/D=" + installDir + "' -Wait");
  for (let i = 0; i < 60; i += 1) { if (fs.existsSync(exe) && fs.existsSync(uninstaller)) return; execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Start-Sleep -Milliseconds 500']); }
  throw new Error('installer did not produce expected executable: ' + exe);
}
function uninstall() {
  if (fs.existsSync(uninstaller)) { try { ps("Start-Process -FilePath '" + uninstaller.replace(/'/g, "''") + "' -ArgumentList '/S' -Wait"); } catch (e) { console.log('uninstaller warning', e.message); } }
  for (let i = 0; i < 40 && fs.existsSync(exe); i += 1) execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Start-Sleep -Milliseconds 500']);
}
async function waitConvert(win) {
  const t0 = Date.now();
  for (;;) {
    const st = await win.evaluate(() => window.omni.convert.getState());
    if (st && ['completed', 'cancelled'].includes(st.status)) return st;
    if (Date.now() - t0 > 90000) throw new Error('convert did not finish: ' + JSON.stringify(st && { status: st.status, total: st.total }));
    await win.waitForTimeout(250);
  }
}
(async () => {
  assert.ok(fs.existsSync(oldSetup), 'v1.0.0 installer must be preserved');
  assert.ok(fs.existsSync(newSetup), 'v1.1.0 installer must exist');
  assert.equal(fs.existsSync(installDir), false, 'test install dir should not already exist');
  try {
    console.log('1) installing v1.0.0 silently...');
    install(oldSetup);
    let app = await electron.launch({ executablePath: exe, args: [], cwd: installDir, env: { ...process.env, OMNI_E2E: '1', OMNI_USER_DATA: userData }, timeout: 60000 });
    let win = await app.firstWindow({ timeout: 30000 }); await win.waitForSelector('.app', { timeout: 20000 });
    const oldInfo = await win.evaluate(() => window.omni.app.info());
    console.log('   old installed version:', oldInfo.version);
    assert.equal(oldInfo.version, '1.0.0');
    await win.evaluate(({ out }) => window.omni.settings.update({ customOutputDir: out, outputDirMode: 'custom', keepOriginal: false, concurrency: 2 }), { out: outDir });
    let st = await win.evaluate(async (p) => window.omni.convert.start([{ key: 'upgrade-test', sourcePath: p, title: 'luv u 2', artist: 'Seto', format: 'flac' }]), src);
    console.log('   old convert start:', JSON.stringify(st));
    st = await waitConvert(win);
    assert.equal(st.status, 'completed'); assert.equal(st.completed, 1);
    const oldHist = await win.evaluate(() => window.omni.history.list());
    assert.ok(oldHist.length >= 1);
    assert.ok(oldHist[0].title.includes('luv u 2') || oldHist[0].title.includes('Seto'));
    const oldSettings = await win.evaluate(() => window.omni.settings.get());
    assert.equal(oldSettings.keepOriginal, false); assert.equal(oldSettings.concurrency, 2); assert.equal(oldSettings.customOutputDir, outDir);
    console.log('   old data created: history', oldHist.length, '| output exists=', fs.existsSync(path.join(outDir, 'Seto - luv u 2.flac')), '| settings keepOriginal=false concurrency=2');
    await app.close();
    assert.ok(fs.existsSync(path.join(userData, 'settings.json')));
    assert.ok(fs.existsSync(path.join(userData, 'history.json')));

    console.log('2) installing v1.1.0 over the existing installation (no uninstall)...');
    install(newSetup);
    const newInfo = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Item -LiteralPath '${exe.replace(/'/g, "''")}').VersionInfo.ProductVersion | ConvertTo-Json`], { encoding: 'utf8' }).trim());
    console.log('   file version after overwrite:', newInfo);
    assert.ok(String(newInfo).startsWith('1.1'));

    app = await electron.launch({ executablePath: exe, args: [], cwd: installDir, env: { ...process.env, OMNI_E2E: '1', OMNI_USER_DATA: userData }, timeout: 60000 });
    win = await app.firstWindow({ timeout: 30000 }); win.on('pageerror', (e) => console.log('[new pageerror]', e.message)); await win.waitForSelector('.app', { timeout: 20000 });
    const info = await win.evaluate(() => window.omni.app.info());
    console.log('   new installed version:', info.version);
    assert.equal(info.version, '1.1.0');
    const settings2 = await win.evaluate(() => window.omni.settings.get());
    assert.equal(settings2.keepOriginal, false, 'old keepOriginal must be preserved');
    assert.equal(settings2.concurrency, 2, 'old concurrency must be preserved');
    assert.equal(settings2.customOutputDir, outDir, 'old custom output dir must be preserved');
    assert.equal(settings2.theme, 'light-glass', 'new theme default is merged for old settings');
    assert.equal(settings2.minMusicDurationSec, 60, 'new min-duration default is merged for old settings');
    const hist2 = await win.evaluate(() => window.omni.history.list());
    console.log('   after upgrade: history entries =', hist2.length, '| settings merged theme=', settings2.theme, 'minDuration=', settings2.minMusicDurationSec);
    assert.equal(hist2.length, oldHist.length);
    assert.equal(hist2[0].title, oldHist[0].title);
    const libState = await win.evaluate(() => window.omni.library.state());
    console.log('   new local library API available: tracks=', libState.tracks.length, 'status=', libState.status);
    assert.ok(Array.isArray(libState.tracks));
    await win.locator('.nav-item', { hasText: '设置' }).click();
    await win.waitForSelector('.theme-card');
    await win.locator('.theme-card', { hasText: '几何蓝墨' }).click();
    await win.waitForFunction(() => document.querySelector('.app')?.getAttribute('data-theme') === 'blueprint', null, { timeout: 5000 });
    const newApiProbe = await win.evaluate(() => window.omni.settings.get());
    assert.equal(newApiProbe.theme, 'blueprint');
    assert.equal(await win.locator('.app').getAttribute('data-theme'), 'blueprint', 'theme applies immediately after upgrade');
    await win.screenshot({ path: path.join(__dirname, 'shots', 'v11-30-upgraded-installed-app.png') });
    await app.close();
    const persisted = JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8'));
    assert.equal(persisted.theme, 'blueprint'); assert.equal(persisted.keepOriginal, false);
    console.log('   persisted new theme after restart:', persisted.theme);
    console.log('UPGRADE TEST OK');
  } finally {
    uninstall();
    console.log('cleanup: install dir exists after uninstall =', fs.existsSync(installDir), '| exe exists =', fs.existsSync(exe));
    if (!fs.existsSync(exe)) { try { fs.rmSync(installDir, { recursive: true, force: true }); } catch {} }
    try { fs.rmSync(userData, { recursive: true, force: true }); fs.rmSync(outDir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(testSrcDir, { recursive: true, force: true }); } catch {}
  }
})().catch((e) => { console.error('UPGRADE TEST FAILED', e && e.stack || e); process.exit(1); });
