const { _electron: electron } = require('playwright-core');
const path = require('path'); const fs = require('fs'); const os = require('os');
require('./prepare-v11-fixtures.cjs');
function walkFiles(dir){ const out=[]; const st=fs.statSync(dir); if(st.isFile()){out.push(dir); return out;} for(const e of fs.readdirSync(dir,{withFileTypes:true})){ const p=path.join(dir,e.name); if(e.isDirectory()) out.push(...walkFiles(p)); else out.push(p);} return out; }
(async () => {
  const root = path.join(__dirname, '..'); const fx = path.join(__dirname, 'fixtures');
  const srcTmp = path.join(fx, 'v11-src'); const extraDir = path.join(fx, 'v11-extra'); const orgTarget = path.join(fx, 'v11-organized');
  fs.rmSync(orgTarget, { recursive: true, force: true }); fs.mkdirSync(orgTarget, { recursive: true });
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-v11-e2e-'));
  const app = await electron.launch({ executablePath: path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'), args: ['.'], cwd: root,
    env: { ...process.env, OMNI_E2E: '1', OMNI_USER_DATA: userData, OMNI_E2E_PICK_DIRS: JSON.stringify([srcTmp, extraDir, orgTarget]) }, timeout: 60000 });
  app.process().stderr.on('data', d => { const s = String(d); if (/TypeError|ReferenceError|Uncaught|is not defined|Cannot find|SQLITE|ERR_/.test(s)) process.stderr.write('[main] ' + s.slice(0, 600)); });
  const win = await app.firstWindow({ timeout: 30000 });
  win.on('console', m => { if (m.type() === 'error') console.log('[renderer:error]', m.text().slice(0, 300)); });
  win.on('pageerror', e => console.log('[pageerror]', (e.stack || e.message).slice(0, 600)));
  const shot = async n => win.screenshot({ path: path.join(__dirname, 'shots', n) });
  const libState = () => win.evaluate(() => window.omni.library.state());
  const waitLib = async (condFn, timeout = 40000) => {
    await win.waitForFunction(async (src) => { const s = await window.omni.library.state(); return (new Function('s', 'return (' + src + ')')(s)); }, condFn.toString().replace(/^[^{]*=>\s*/, ''), { timeout }).catch(async e => { const s = await libState(); throw new Error('waitLib timeout ' + condFn.toString() + ' snapshot=' + JSON.stringify({status:s.status, tracks:s.tracks.length, err:s.error, progress:s.progress})); });
  };
  await win.waitForSelector('.app', { timeout: 20000 });
  // 1. add folder
  await win.getByRole('button', { name: /选择音乐文件夹/ }).click();
  await win.waitForFunction(() => document.querySelectorAll('.track-row').length === 6, null, { timeout: 30000 });
  await win.waitForFunction(async () => { const s = await window.omni.library.state(); return s.status === 'idle' && s.tracks.length >= 6; }, null, { timeout: 30000 });
  console.log('1) converted list rows=6; library tracks=', (await libState()).tracks.length);
  await win.waitForTimeout(600); await shot('v11-04-convert-list.png');

  // 2. local search in convert
  await win.locator('.track-search input').fill('Night');
  await win.waitForTimeout(250);
  console.log('2) search Night rows=', await win.locator('.track-row').count(), '| title=', await win.locator('.track-row .track-title').first().innerText(), '| meta=', await win.locator('.bulk-filter-count').innerText());
  await win.locator('.track-search input').fill('找不到的歌曲xyz'); await win.waitForTimeout(200);
  console.log('   no-match empty visible=', await win.locator('.track-list-empty').isVisible());
  await win.locator('.track-list-empty button').click(); await win.waitForTimeout(200);
  console.log('   cleared rows=', await win.locator('.track-row').count(), '|', await win.locator('.bulk-count').innerText());

  // 3. refresh detects added + removed files, keeps selection
  fs.copyFileSync(path.join(srcTmp, 'Seto - luv u 2.ncm'), path.join(srcTmp, '新加文件 - 刷新测试.ncm'));
  await win.locator('.page-head-actions .btn', { hasText: '刷新' }).click();
  await win.waitForFunction(() => document.querySelectorAll('.track-row').length === 7, null, { timeout: 30000 });
  await win.waitForTimeout(300);
  console.log('3) after add+refresh rows=', await win.locator('.track-row').count(), '|', await win.locator('.bulk-count').innerText());
  fs.unlinkSync(path.join(srcTmp, '新加文件 - 刷新测试.ncm'));
  await win.locator('.page-head-actions .btn', { hasText: '刷新' }).click();
  await win.waitForFunction(() => document.querySelectorAll('.track-row').length === 6, null, { timeout: 30000 });
  await win.waitForTimeout(300);
  console.log('   after delete+refresh rows=', await win.locator('.track-row').count(), '|', await win.locator('.bulk-count').innerText());

  // 4. discovery modal
  await win.locator('.btn-discover').click(); await win.waitForSelector('.discovery-modal');
  await win.waitForFunction(() => !document.querySelector('.disc-detect-loading'), null, { timeout: 15000 });
  console.log('4) discovery detected NetEase paths:', await win.locator('.disc-detect-card .disc-path-row').count());
  await shot('v11-05-discovery-setup.png');
  await win.locator('.disc-scope-card', { hasText: '只扫描指定路径' }).click();
  await win.waitForSelector('.disc-custom-paths .btn');
  await win.locator('.disc-custom-paths .btn').click();
  await win.waitForSelector('.disc-custom-paths .disc-path-row');
  console.log('   custom path:', await win.locator('.disc-custom-paths .disc-path-text').first().innerText());
  await win.locator('.disc-footer-actions .btn-primary').click();
  await win.waitForSelector('.disc-results', { timeout: 60000 });
  await win.waitForTimeout(300);
  console.log('   results summary:', (await win.locator('.disc-result-title b').innerText()));
  const folderCount = await win.locator('.disc-folder').count(); console.log('   result folders=', folderCount, '| meta=', (await win.locator('.disc-folder-meta').first().innerText()));
  await shot('v11-06-discovery-results.png');
  if (folderCount > 0) {
    const folder = win.locator('.disc-folder').first();
    await folder.locator('.disc-folder-row .check').click(); await win.waitForTimeout(200);
    console.log('   folder selected ->', (await win.locator('.disc-selected-count').innerText()).replace(/\n/g,' '));
    await folder.locator('.disc-expand').click(); await win.waitForTimeout(200);
    const songs = folder.locator('.disc-song-row'); console.log('   folder songs=', await songs.count(), '| formats=', await folder.locator('.disc-format').allInnerTexts());
    // uncheck one song, count should drop by 1; re-check it
    await songs.first().locator('.check').click(); await win.waitForTimeout(150);
    console.log('   after uncheck one ->', (await win.locator('.disc-selected-count').innerText()).replace(/\n/g,' '));
    await songs.first().locator('.check').click(); await win.waitForTimeout(150);
    await win.screenshot({ path: path.join(__dirname, 'shots', 'v11-06b-discovery-selected.png') });
    await win.locator('.disc-footer-actions .btn-primary').click();
    await win.waitForSelector('.discovery-modal', { state: 'detached', timeout: 60000 });
    await win.waitForFunction(() => document.querySelectorAll('.track-row').length >= 7, null, { timeout: 30000 });
    await win.waitForFunction(async () => { const s = await window.omni.library.state(); return s.status === 'idle' && s.tracks.length >= 10; }, null, { timeout: 40000 });
    const st = await libState(); console.log('   after import: convert rows=', await win.locator('.track-row').count(), '| library tracks=', st.tracks.length, '| roots=', st.roots.length);
    console.log('   library formats:', JSON.stringify(st.tracks.reduce((m,t)=>{m[t.format]=(m[t.format]||0)+1;return m},{})));
  }

  // 5. library page overview
  await win.locator('.nav-item', { hasText: '歌曲管理' }).click(); await win.waitForSelector('.library-page');
  await win.waitForFunction(() => !!document.querySelector('.lib-tabs-stats'), null, { timeout: 10000 });
  await win.waitForTimeout(500);
  console.log('5) library stats:', (await win.locator('.lib-tabs-stats').innerText()).replace(/\n/g,' '), '| rows=', await win.locator('.lib-rows .lib-row').count());
  await shot('v11-07-library-overview.png');
  await win.locator('.lib-search input').fill('Night Breeze'); await win.waitForTimeout(250);
  console.log('   library search rows=', await win.locator('.lib-rows .lib-row').count());
  await win.locator('.lib-search input').fill(''); await win.waitForTimeout(150);

  // 6. organise (copy, artist -> album)
  await win.locator('.lib-tab', { hasText: '分类整理' }).click(); await win.waitForSelector('.org-page'); await win.waitForTimeout(200);
  await win.locator('.org-path').click();
  await win.waitForFunction(() => document.querySelector('.org-path')?.textContent.includes('v11-organized'), null, { timeout: 5000 });
  console.log('6) org target=', await win.locator('.org-path').innerText());
  await win.locator('.org-submit-row .btn-primary').click(); await win.waitForSelector('.confirm-card');
  console.log('   confirm:', (await win.locator('.confirm-card .confirm-title').innerText()));
  await win.locator('.confirm-card .btn-primary').click();
  await win.waitForSelector('.org-report', { timeout: 90000 });
  await win.waitForTimeout(300);
  console.log('   report:', (await win.locator('.org-report').innerText()).replace(/\n/g,' | ').slice(0,220));
  const orgFiles = walkFiles(orgTarget).filter(p => /\.(ncm|flac|mp3)$/i.test(p));
  console.log('   organized files=', orgFiles.length, '| top dirs:', fs.readdirSync(orgTarget).join(' ; ').slice(0,300));
  console.log('   sample:', orgFiles.slice(0,3).map(p=>path.relative(orgTarget,p)).join(' | '));
  await shot('v11-08-organize-report.png');

  // 7. batch rename
  await win.locator('.lib-tab', { hasText: '批量改名' }).click(); await win.waitForSelector('.rename-settings');
  await win.waitForSelector('.rename-preview-row', { timeout: 15000 });
  console.log('7) rename preview rows=', await win.locator('.rename-preview-row').count(), '| summary=', (await win.locator('.rename-summary').innerText()).replace(/\n/g,' '));
  await win.locator('.rename-preset', { hasText: '歌手-歌名' }).click();
  await win.waitForFunction(() => document.querySelector('.rename-preview-row')?.textContent.includes('歌手') || document.querySelector('.rename-preview-row'), null, { timeout: 5000 });
  await win.waitForTimeout(700);
  console.log('   first preview:', (await win.locator('.rename-preview-row').first().innerText()).replace(/\n/g,' => ').slice(0,200));
  await shot('v11-09a-rename-preview.png');
  await win.locator('.rename-start').click(); await win.waitForSelector('.confirm-card');
  await win.locator('.confirm-card .btn-primary').click();
  await win.waitForSelector('.rename-settings .org-report', { timeout: 60000 });
  await win.waitForTimeout(600);
  console.log('   rename report:', (await win.locator('.rename-settings .org-report').innerText()).replace(/\n/g,' | ').slice(0,200));
  const stAfterRename = await libState(); console.log('   library after rename: tracks=', stAfterRename.tracks.length, '| sample names=', stAfterRename.tracks.slice(0,3).map(t=>t.fileName).join(' | '));
  console.log('   all rename contain dash=', stAfterRename.tracks.every(t=>t.fileName.includes('-')));
  await shot('v11-09-rename-report.png');

  // 8. duplicates
  await win.locator('.lib-tab', { hasText: '重复歌曲' }).click(); await win.waitForSelector('.dup-page');
  await win.locator('.dup-hero-action .btn-primary').click();
  await win.waitForSelector('.dup-group', { timeout: 60000 });
  await win.waitForTimeout(400);
  const groups = await win.locator('.dup-group').count(); const kinds = await win.locator('.dup-kind').allInnerTexts();
  console.log('8) dup groups=', groups, '| kinds=', kinds.join(','), '| summary=', (await win.locator('.dup-summary').innerText()).replace(/\n/g,' | ').slice(0,200));
  console.log('   dup rows sample=', (await win.locator('.dup-group').first().innerText()).replace(/\n/g,' | ').slice(0,300));
  await shot('v11-10-duplicates.png');
  const beforeCount = (await libState()).tracks.length;
  await win.locator('.dup-actionbar .btn-danger').click(); await win.waitForSelector('.confirm-card'); await win.waitForTimeout(200);
  console.log('   trash confirm:', await win.locator('.confirm-card .confirm-title').innerText());
  await shot('v11-10b-duplicates-confirm.png');
  await win.locator('.confirm-card .btn-danger').click();
  await win.waitForFunction(() => document.querySelector('.dup-page')?.textContent.includes('没有发现需要处理的重复歌曲或歌词') || document.querySelector('.dup-group'), null, { timeout: 60000 });
  await win.waitForTimeout(1200);
  const afterCount = (await libState()).tracks.length;
  console.log('   after cleanup library tracks', beforeCount, '->', afterCount, '| empty message=', await win.locator('.dup-page').innerText().then(t=>t.includes('没有发现需要处理的重复歌曲或歌词')));
  await shot('v11-11-duplicates-cleaned.png');

  console.log('V11 E2E OK');
  await app.close();
})().catch(e => { console.error('V11 E2E FAIL', e && e.stack || e); process.exit(1); });
