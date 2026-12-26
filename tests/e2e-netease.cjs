const { _electron: electron } = require('playwright-core');
const path = require('path'); const fs = require('fs'); const os = require('os');
(async () => {
  const root = path.join(__dirname, '..'); const dlDir = path.join(__dirname, 'fixtures', 'e2e-dl');
  fs.rmSync(dlDir, { recursive: true, force: true }); fs.mkdirSync(dlDir, { recursive: true });
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-e2e-net-'));
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ downloadDir: dlDir, quality: 'exhigh', downloadDecode: true, downloadConcurrency: 2 }));
  const app = await electron.launch({
    executablePath: path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'), args: ['.'], cwd: root,
    env: { ...process.env, OMNI_E2E: '1', OMNI_USER_DATA: userData }, timeout: 60000,
  });
  app.process().stderr.on('data', d => { const s = String(d); if (/TypeError|ReferenceError|Uncaught|is not defined/.test(s)) process.stderr.write('[main] ' + s); });
  const win = await app.firstWindow({ timeout: 30000 });
  win.on('console', m => { if (m.type() === 'error') console.log('[renderer:error]', m.text().slice(0, 300)); });
  win.on('pageerror', e => console.log('[pageerror]', e.message));
  const shot = async n => win.screenshot({ path: path.join(__dirname, 'shots', n) });
  await win.waitForSelector('.app', { timeout: 20000 });
  await win.locator('.nav-item', { hasText: '网易云音乐' }).click();
  await win.waitForSelector('.netease-page');
  await win.waitForTimeout(1200);
  await shot('11-netease-guest.png');
  console.log('guest heading:', await win.locator('.netease-main .nm-title').innerText());

  // login modal
  await win.locator('.page-head-actions .btn', { hasText: '扫码登录' }).click();
  await win.waitForSelector('.login-modal');
  await win.waitForSelector('.qr-frame img', { timeout: 20000 });
  await win.waitForTimeout(500);
  await shot('12-login-qr.png');
  console.log('login status:', await win.locator('.login-status').innerText());
  await win.locator('.login-modal .modal-close').click();
  await win.waitForSelector('.login-modal', { state: 'detached' });
  console.log('login modal closed');

  // search
  await win.locator('.search-input').fill('God knows 平野绫');
  await win.locator('.search-input').press('Enter');
  await win.waitForSelector('.nt-row', { timeout: 20000 });
  await win.waitForTimeout(400);
  console.log('search rows:', await win.locator('.nt-row').count(), '| title:', await win.locator('.nm-title').innerText(), '| count:', await win.locator('.nm-count').innerText());
  await shot('13-search-results.png');

  // select the free "神前暁 / 平野綾" result
  const row = win.locator('.nt-row', { hasText: '神前暁' }).first();
  console.log('target row:', (await row.innerText()).replace(/\n/g, ' | '));
  await row.click();
  await win.waitForTimeout(300);
  console.log('selected:', await win.locator('.na-selected').innerText(), '| start disabled:', await win.locator('.na-start').isDisabled());
  await shot('14-search-selected.png');

  await win.locator('.na-start').click();
  await win.waitForSelector('.dl-strip.is-running', { timeout: 8000 }).catch(() => console.log('did not catch running strip'));
  await shot('15-downloading.png');
  await win.waitForSelector('.dl-strip.is-done', { timeout: 180000 });
  await win.waitForTimeout(600);
  console.log('dl strip:', (await win.locator('.dl-strip').innerText()).replace(/\n/g, ' | '));
  await shot('16-download-done.png');
  const st = await win.evaluate(() => window.omni.netease.downloadState());
  console.log('dl state:', JSON.stringify({ status: st.status, total: st.total, completed: st.completed, failed: st.failed, skipped: st.skipped, items: Object.values(st.items).map(x => ({ name: x.name, status: x.status, fmt: x.format, quality: x.quality, bytes: x.bytes, err: x.error, warn: x.warning, out: x.outputPath ? path.basename(x.outputPath) : '' })) }));
  console.log('dl files:', fs.readdirSync(dlDir).join(' | '));
  console.log('selected after done:', await win.locator('.na-selected').innerText());

  // report modal
  await win.locator('.dl-strip .btn', { hasText: '详情' }).click();
  await win.waitForSelector('.report-modal');
  await win.waitForTimeout(400);
  await shot('17-download-report.png');
  console.log('report text:', (await win.locator('.report-row').first().innerText()).replace(/\n/g, ' | ').slice(0, 260));
  await win.locator('.report-modal .modal-close').click();
  await win.waitForSelector('.report-modal', { state: 'detached' });

  // history includes download
  await win.locator('.nav-item', { hasText: '历史记录' }).click();
  await win.waitForSelector('.history-row', { timeout: 5000 });
  await win.waitForTimeout(300);
  console.log('history rows after download:', await win.locator('.history-row').count(), '| first:', (await win.locator('.history-row').first().innerText()).replace(/\n/g, ' | ').slice(0, 250));
  await shot('18-history-download.png');

  await app.close();
  console.log('E2E netease flow OK');
})().catch(e => { console.error('E2E FAIL', e); process.exit(1); });
