const { _electron: electron } = require('playwright-core');
const path = require('path'); const fs = require('fs'); const os = require('os');
const { File } = require('node-taglib-sharp');
(async () => {
  const root = path.join(__dirname, '..'); const fixtureSrc = path.join(__dirname, 'fixtures', 'e2e-src'); const src = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-e2e-src-')); fs.cpSync(fixtureSrc, src, { recursive: true }); const out = path.join(__dirname, 'fixtures', 'e2e-out');
  fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-e2e-'));
  const app = await electron.launch({
    executablePath: path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'), args: ['.'], cwd: root,
    env: { ...process.env, OMNI_E2E: '1', OMNI_USER_DATA: userData, OMNI_E2E_PICK_DIRS: JSON.stringify([src, out]), OMNI_E2E_PICK_FILES: '[]' },
    timeout: 60000,
  });
  app.process().stderr.on('data', d => { const s = String(d); if (/TypeError|ReferenceError|Uncaught|Cannot find|is not defined/.test(s)) process.stderr.write('[main] ' + s); });
  const win = await app.firstWindow({ timeout: 30000 });
  win.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log('[renderer:' + m.type() + ']', m.text()); });
  win.on('pageerror', e => console.log('[pageerror]', e.message));
  const shot = async n => win.screenshot({ path: path.join(__dirname, 'shots', n) });
  await win.waitForSelector('.app', { timeout: 20000 });
  console.log('title:', await win.title());
  await win.getByRole('button', { name: /选择音乐文件夹/ }).click();
  await win.waitForSelector('.track-row', { timeout: 30000 });
  await win.waitForTimeout(700);
  console.log('rows:', await win.locator('.track-row').count(), '| summary:', await win.locator('.bulk-count').innerText());
  await shot('02-list.png');

  // Detail modal
  await win.locator('.track-row').first().locator('.col-main').click();
  await win.waitForSelector('.detail-modal');
  await win.waitForTimeout(400);
  console.log('detail title:', await win.locator('.detail-modal .text-input').first().inputValue());
  await shot('06-detail.png');
  await win.locator('.detail-modal .modal-close').click();
  await win.waitForSelector('.detail-modal', { state: 'detached' });

  // Custom output directory
  await win.locator('.settings-panel .segmented-item', { hasText: '自定义' }).click();
  await win.locator('.settings-panel .path-picker').click();
  await win.waitForFunction(() => document.querySelector('.settings-panel .path-picker')?.textContent.includes('e2e-out'), null, { timeout: 5000 });
  console.log('settings after pick:', JSON.stringify(await win.evaluate(() => window.omni.settings.get())));
  await win.waitForTimeout(200);
  await shot('03-ready.png');

  // Start conversion
  await win.locator('.btn-start').click();
  await win.waitForSelector('.job-strip.is-running', { timeout: 5000 }).catch(() => console.log('did not catch running strip (may have finished quickly)'));
  await shot('04-running.png');
  await win.waitForSelector('.job-strip.is-done', { timeout: 120000 });
  await win.waitForTimeout(900);
  console.log('done counts:', (await win.locator('.job-strip.is-done .job-strip-counts').innerText()).replace(/\n/g, ' '));
  await shot('05-done.png');
  console.log('out files:', fs.readdirSync(out).join(' | '));
  const st = await win.evaluate(() => window.omni.convert.getState());
  console.log('state:', JSON.stringify({ status: st.status, total: st.total, completed: st.completed, failed: st.failed, skipped: st.skipped, items: Object.values(st.items).map(x => ({ s: x.status, err: x.error, fmt: x.format, out: x.outputPath ? path.basename(x.outputPath) : '' })) }));
  console.log('selected after:', await win.locator('.bulk-count').innerText());

  // Playback preview
  await win.locator('.row-play').first().click();
  await win.waitForSelector('.player-bar', { timeout: 5000 });
  await win.waitForTimeout(1800);
  const audio = await win.evaluate(() => { const a = document.querySelector('.player-bar audio'); return a ? { paused: a.paused, t: a.currentTime, d: a.duration, err: a.error && a.error.code } : null; });
  console.log('audio state:', JSON.stringify(audio));
  await shot('07-player.png');

  // Tag edit on a successful output file (first success row)
  const successRow = win.locator('.track-row.is-success').first();
  await successRow.locator('.col-main').click();
  await win.waitForSelector('.detail-modal');
  const titleInput = win.locator('.detail-modal .text-input').first();
  const orig = await titleInput.inputValue();
  const edited = orig + '（校对）';
  await titleInput.fill(edited);
  await win.locator('.detail-modal .detail-footer-right .btn-primary').click();
  await win.waitForTimeout(900);
  const stNow = await win.evaluate(() => window.omni.convert.getState());
  const rec = Object.values(stNow.items).find(x => x.meta && x.meta.title === orig);
  const outputPath = rec.outputPath;
  let f = File.createFromPath(outputPath); console.log('tag after edit:', f.tag.title, '| expected:', edited, '| pics:', f.tag.pictures.length); f.dispose();
  console.log('modal toast/body:', (await win.locator('.toast-stack').innerText().catch(() => '')).slice(0, 200).replace(/\n/g, ' '));
  // revert title
  await titleInput.fill(orig);
  await win.locator('.detail-modal .detail-footer-right .btn-primary').click();
  await win.waitForTimeout(700);
  f = File.createFromPath(outputPath); console.log('tag after revert:', f.tag.title); f.dispose();
  await shot('08-detail-success.png');
  await win.locator('.detail-modal .modal-close').click();
  await win.waitForSelector('.detail-modal', { state: 'detached' });

  // History
  await win.locator('.nav-item', { hasText: '历史记录' }).click();
  await win.waitForSelector('.history-row', { timeout: 5000 });
  await win.waitForTimeout(400);
  console.log('history rows:', await win.locator('.history-row').count(), '| stats:', (await win.locator('.stat-grid').innerText()).replace(/\n/g, ' '));
  await shot('09-history.png');

  // Settings
  await win.locator('.nav-item', { hasText: '设置' }).click();
  await win.waitForSelector('.settings-card');
  await win.waitForTimeout(400);
  await shot('10-settings.png');

  await app.close();
  console.log('E2E convert flow OK');
})().catch(async e => { console.error('E2E FAIL', e); process.exit(1); });
