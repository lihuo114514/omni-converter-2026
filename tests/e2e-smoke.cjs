const { _electron: electron } = require('playwright-core');
const path = require('path'); const fs = require('fs'); const os = require('os');
(async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-e2e-'));
  const app = await electron.launch({
    executablePath: path.join(__dirname, '..', 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: ['.'], cwd: path.join(__dirname, '..'),
    env: { ...process.env, OMNI_E2E: '1', OMNI_USER_DATA: userData },
    timeout: 60000,
  });
  app.process().stderr.on('data', d => { const s = String(d); if (!/DevTools|ERROR:gpu|Passthrough is not supported/.test(s)) process.stderr.write('[main] ' + s); });
  const win = await app.firstWindow({ timeout: 30000 });
  win.on('console', m => console.log('[renderer]', m.type(), m.text()));
  win.on('pageerror', e => console.log('[pageerror]', e.message));
  await win.waitForSelector('.app', { timeout: 20000 });
  await win.waitForTimeout(1200);
  console.log('title:', await win.title(), '| viewport:', await win.evaluate(() => ({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })));
  await win.screenshot({ path: path.join(__dirname, 'shots', '01-empty.png') });
  console.log('app info:', JSON.stringify(await win.evaluate(() => window.omni.app.info())));
  console.log('userData', userData);
  await app.close();
  console.log('closed');
})().catch(e => { console.error('E2E FAIL', e); process.exit(1); });
