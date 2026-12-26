const { _electron: electron } = require('playwright-core');
const path = require('path'); const fs = require('fs'); const os = require('os');
const { File } = require('node-taglib-sharp');
(async () => {
  const root = path.join(__dirname, '..');
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-src-')); const out = path.join(root, 'tests', 'fixtures', 'e2e-misc-out');
  fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
  const a='市川淳 - ヨスガノソラ メインテーマ -願い-.ncm', b='Seto - luv u 2.ncm';
  fs.copyFileSync(path.join(__dirname,'fixtures','e2e-src',a), path.join(src,a)); fs.copyFileSync(path.join(__dirname,'fixtures','e2e-src',a.replace(/\.ncm$/,'.lrc')), path.join(src,a.replace(/\.ncm$/,'.lrc')));
  fs.copyFileSync(path.join(__dirname,'fixtures','e2e-src',b), path.join(src,b));
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-e2e-misc-'));
  const app = await electron.launch({ executablePath: path.join(root,'node_modules','electron','dist','electron.exe'), args:['.'], cwd: root, env: { ...process.env, OMNI_E2E:'1', OMNI_USER_DATA:userData, OMNI_E2E_PICK_DIRS: JSON.stringify([src,out]) }, timeout:60000 });
  const win = await app.firstWindow({ timeout:30000 });
  win.on('pageerror', e => console.log('[pageerror]', e.message));
  win.on('console', m => { if (m.type()==='error') console.log('[renderer:error]', m.text().slice(0,300)); });
  const shot = async n => win.screenshot({ path: path.join(__dirname, 'shots', n) });
  await win.waitForSelector('.app'); await win.waitForTimeout(400);
  await win.getByRole('button', { name: /选择音乐文件夹/ }).click();
  await win.waitForSelector('.track-row'); await win.waitForTimeout(300);
  console.log('rows:', await win.locator('.track-row').count(), '|', await win.locator('.bulk-count').innerText());
  // deselect second row through its checkbox label
  await win.locator('.track-row').nth(1).locator('.col-check .check').click();
  console.log('after deselect:', await win.locator('.bulk-count').innerText());
  // v1.2 defaults to removing the source after success; only toggle it off when it is currently on.
  if ((await win.evaluate(() => window.omni.settings.get())).keepOriginal) await win.locator('.settings-panel .switch-row .switch').click();
  console.log('keepOriginal now:', (await win.evaluate(() => window.omni.settings.get())).keepOriginal, '| hint:', await win.locator('.switch-row .setting-hint').innerText());
  // custom output dir
  await win.locator('.settings-panel .segmented-item', { hasText:'自定义' }).click();
  await win.locator('.settings-panel .path-picker').click();
  await win.waitForFunction(() => document.querySelector('.settings-panel .path-picker')?.textContent.includes('e2e-misc-out'));
  await shot('21-misc-ready.png');
  await win.locator('.btn-start').click();
  await win.waitForSelector('.job-strip.is-done', { timeout: 60000 }); await win.waitForTimeout(500);
  console.log('done:', (await win.locator('.job-strip-counts').innerText()).replace(/\n/g,' '));
  console.log('out files:', fs.readdirSync(out).join(' | '));
  console.log('src after (selected should be recycled):', fs.readdirSync(src).join(' | '));
  console.log('expected listener: source a gone =', !fs.existsSync(path.join(src,a)), '| source b remains =', fs.existsSync(path.join(src,b)));
  const st = await win.evaluate(() => window.omni.convert.getState());
  console.log('state:', JSON.stringify(Object.values(st.items).map(x => ({s:x.status, removed:x.sourceRemoved, warn:x.warning, out:x.outputPath ? path.basename(x.outputPath) : ''}))));
  const outputPath = Object.values(st.items)[0].outputPath;
  // edit tag on the correct successful row
  await win.locator('.track-row.is-success .col-main').click(); await win.waitForSelector('.detail-modal');
  const inputs = win.locator('.detail-modal .text-input'); const orig = await inputs.nth(0).inputValue();
  await inputs.nth(0).fill('校对后的标题_' + orig); await win.locator('.detail-modal .detail-footer-right .btn-primary').click(); await win.waitForTimeout(700);
  let f = File.createFromPath(outputPath); console.log('tag title after edit:', f.tag.title, '| file expected:', path.basename(outputPath)); f.dispose();
  await win.locator('.detail-modal .modal-close').click(); await win.waitForSelector('.detail-modal', { state:'detached' });
  console.log('row title after save:', await win.locator('.track-row.is-success .track-title').innerText());

  // history: cancel clear once, then clear
  await win.locator('.nav-item', { hasText:'历史记录' }).click(); await win.waitForSelector('.history-row'); await win.waitForTimeout(200);
  await win.locator('.page-head-actions .btn', { hasText:'清空历史' }).click(); await win.waitForSelector('.confirm-card');
  await win.waitForTimeout(200); await shot('22-misc-clear-confirm.png');
  await win.locator('.confirm-card .btn', { hasText:'取消' }).click(); await win.waitForSelector('.confirm-card', { state:'detached' });
  console.log('history rows after cancel:', await win.locator('.history-row').count());
  await win.locator('.page-head-actions .btn', { hasText:'清空历史' }).click(); await win.waitForSelector('.confirm-card');
  await win.locator('.confirm-card .btn-danger').click();
  await win.waitForSelector('.history-empty'); console.log('history empty after confirm:', await win.locator('.history-row').count());

  // settings reset confirm
  await win.locator('.nav-item', { hasText:'设置' }).click(); await win.waitForSelector('.settings-card');
  await win.locator('.btn', { hasText:'恢复默认设置' }).click(); await win.waitForSelector('.confirm-card');
  await win.locator('.confirm-card .btn', { hasText:'取消' }).click(); await win.waitForSelector('.confirm-card', { state:'detached' });
  await win.locator('.btn', { hasText:'恢复默认设置' }).click(); await win.waitForSelector('.confirm-card');
  await win.locator('.confirm-card .btn-primary').click(); await win.waitForTimeout(800);
  const s2 = await win.evaluate(() => window.omni.settings.get()); console.log('settings after reset:', JSON.stringify({outputDirMode:s2.outputDirMode, keepOriginal:s2.keepOriginal, conflictPolicy:s2.conflictPolicy, lyricsMode:s2.lyricsMode, concurrency:s2.concurrency}));
  console.log('confirm closed:', await win.locator('.confirm-card').count() === 0);

  // selected songs modal in NetEase search
  await win.locator('.nav-item', { hasText:'网易云音乐' }).click(); await win.waitForSelector('.netease-page');
  await win.locator('.search-input').fill('God knows 平野绫'); await win.locator('.search-input').press('Enter');
  await win.waitForSelector('.nt-row', { timeout:20000 }); await win.waitForTimeout(300);
  await win.locator('.nt-row').first().click(); await win.waitForTimeout(200);
  await win.locator('.na-left .btn', { hasText:'查看已选' }).click(); await win.waitForSelector('.selected-modal');
  await win.waitForTimeout(300); await shot('23-selected-songs-modal.png');
  console.log('selected modal rows:', await win.locator('.selected-row').count());
  await win.locator('.selected-modal .modal-close').click(); await win.waitForSelector('.selected-modal', { state:'detached' });

  // check narrow window layout
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setSize(1040, 690); });
  await win.waitForTimeout(700); await shot('24-narrow-1040.png');
  console.log('viewport after resize:', await win.evaluate(() => ({w:innerWidth,h:innerHeight})));
  await app.close(); console.log('MISC E2E OK');
})().catch(e => { console.error('MISC E2E FAIL', e); process.exit(1); });
