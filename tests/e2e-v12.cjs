'use strict';
const { _electron: electron } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path'); const http = require('http');
const ncm = require('../electron/ncm.cjs'); const { File } = require('node-taglib-sharp');
function walk(d, out = []) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p, out); else out.push(p); } return out; }
(async () => {
  const root = path.join(__dirname, '..'); const FIX = path.join(__dirname, 'fixtures'); const LONG = path.join(FIX, 'audio-long-tone.flac'); const SAMPLE = path.join(FIX, 'sample.mp3');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-v12-e2e-')); const music = path.join(base, 'music'); const target = path.join(base, 'organized'); const ud = path.join(base, 'userdata'); fs.mkdirSync(music); fs.mkdirSync(target); fs.mkdirSync(ud);
  const mkFlac = (name, fields) => { const p = path.join(music, name); fs.copyFileSync(LONG, p); ncm.writeAudioTags(p, fields); return p; };
  mkFlac('nujabes, Shingo2 - Feather.flac', { title: 'Feather', artist: 'nujabes / Shingo2', album: 'Modal Soul' });
  fs.writeFileSync(path.join(music, 'nujabes, Shingo2 - Feather.lrc'), '[00:00.00]Feather words');
  mkFlac('Alpha & Beta - Joint.flac', { title: 'Joint', artist: 'Alpha & Beta', album: 'Together' });
  fs.copyFileSync(SAMPLE, path.join(music, 'Annabel - Mistake A.mp3')); fs.copyFileSync(SAMPLE, path.join(music, 'Annabel - Mistake B.mp3'));
  fs.writeFileSync(path.join(music, 'one.lrc'), '[00:00.00]identical words'); fs.writeFileSync(path.join(music, 'two.lrc'), '[00:00.00]identical words');

  // Local OpenAI-compatible mock: no real account, no cost.
  const aiRequests = [];
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => {
      let data = {}; try { data = JSON.parse(body); } catch {}
      aiRequests.push(data);
      let results = [];
      try {
        const songs = JSON.parse(data.messages[1].content).songs;
        results = songs.map((s) => {
          const low = /AILow/.test(s.title);
          const high = /AIHigh/.test(s.title);
          return { id: s.id, subtitle: null, releaseDate: low ? '2019-03-04' : '2021-06-01', genre: low ? '民谣' : '流行', language: '英语', confidence: low ? 0.4 : 0.95, uncertainFields: low ? ['genre'] : [] };
        });
      } catch { results = []; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ results }) } }], usage: { prompt_tokens: 60, completion_tokens: 25, total_tokens: 85 } }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); const aiPort = server.address().port;

  const app = await electron.launch({ executablePath: path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'), args: ['.'], cwd: root,
    env: { ...process.env, OMNI_E2E: '1', OMNI_USER_DATA: ud, OMNI_E2E_PICK_DIRS: JSON.stringify([target]) }, timeout: 60000 });
  app.process().stderr.on('data', (d) => { const s = String(d); if (/TypeError|ReferenceError|Uncaught|is not defined/.test(s)) process.stderr.write('[main] ' + s.slice(0, 500)); });
  const win = await app.firstWindow({ timeout: 30000 });
  win.on('console', (m) => { if (m.type() === 'error') console.log('[renderer:error]', m.text().slice(0, 300)); });
  win.on('pageerror', (e) => console.log('[pageerror]', (e.stack || e.message).slice(0, 600)));
  const shot = async (n) => win.screenshot({ path: path.join(__dirname, 'shots', n) });
  const state = () => win.evaluate(() => window.omni.library.state());
  const waitState = async (fn, timeout = 40000) => { const t0 = Date.now(); for (;;) { const s = await state(); if (fn(s)) return s; if (Date.now() - t0 > timeout) throw new Error('waitState timeout: ' + JSON.stringify({ status: s.status, tracks: s.tracks.length, lyrics: s.lyrics?.length, scanning: s.status, error: s.error })); await win.waitForTimeout(200); } };
  await win.waitForSelector('.app', { timeout: 20000 });
  await win.evaluate((m) => window.omni.library.addSources({ roots: [m], label: 'v12 E2E' }), music);
  await waitState((s) => s.status === 'idle' && s.tracks.length === 4);
  console.log('1) initial library tracks=4, lyrics=', (await state()).lyrics.length);
  await win.locator('.nav-item', { hasText: '歌曲管理' }).click(); await win.waitForSelector('.library-page .lib-tabs'); await win.waitForTimeout(500);
  assert.ok((await win.locator('.lib-tabs-stats').innerText()).includes('个歌词'));
  await shot('v12-12-library-with-lyrics.png');

  // Organize with ambiguous artist -> user confirmation modal (AI not configured -> asks user).
  await win.locator('.lib-tab', { hasText: '分类整理' }).click(); await win.waitForSelector('.org-page');
  await win.locator('.org-path').click();
  await win.waitForFunction(() => document.querySelector('.org-path')?.textContent.includes('organized'), null, { timeout: 5000 });
  await win.locator('.org-add-row .switch').click();
  await win.locator('.org-submit-row .btn-primary').click();
  await win.waitForSelector('.artist-split-modal', { timeout: 10000 });
  const pendingText = await win.locator('.artist-split-modal .as-token b').allInnerTexts();
  console.log('2) artist split modal tokens=', pendingText);
  assert.ok(pendingText.includes('Alpha & Beta'));
  await shot('v12-13-artist-split-modal.png');
  const ambItem = win.locator('.as-item', { hasText: 'Alpha & Beta' });
  await ambItem.locator('.as-option', { hasText: '多位歌手合作' }).click();
  await win.locator('.artist-split-modal .as-footer .btn-primary').click();
  await win.waitForSelector('.artist-split-modal', { state: 'detached' });
  await win.waitForSelector('.confirm-card');
  await win.locator('.confirm-card .btn-primary').click();
  await win.waitForSelector('.org-report', { timeout: 90000 }); await win.waitForTimeout(400);
  console.log('   organize report:', (await win.locator('.org-report').innerText()).replace(/\n/g, ' | ').slice(0, 220));
  for (const rel of ['nujabes/Modal Soul/nujabes, Shingo2 - Feather.flac', 'Shingo2/Modal Soul/nujabes, Shingo2 - Feather.flac', 'nujabes/Modal Soul/歌词/nujabes, Shingo2 - Feather.lrc', 'Shingo2/Modal Soul/歌词/nujabes, Shingo2 - Feather.lrc', 'Alpha/Together/Alpha & Beta - Joint.flac', 'Beta/Together/Alpha & Beta - Joint.flac']) {
    assert.ok(fs.existsSync(path.join(target, ...rel.split('/'))), 'missing organized file ' + rel);
  }
  assert.equal(fs.existsSync(path.join(target, 'Alpha & Beta')), false);
  await waitState((s) => s.status === 'idle' && s.tracks.length === 10 && s.lyrics.length === 5, 50000);
  console.log('   after organize: tracks=10 lyrics=5 artistCopies=', (await state()).artistCopies.length);
  await shot('v12-14-organize-report-v12.png');

  // Add post-organize multi-artist duplicate pair (no artistCopy marker) -> should require confirmation, not auto cleanup.
  mkFlac('Gamma & Delta - Duo A.flac', { title: 'Duo', artist: 'Gamma & Delta', album: 'Duo Album' });
  fs.copyFileSync(path.join(music, 'Gamma & Delta - Duo A.flac'), path.join(music, 'Gamma & Delta - Duo B.flac'));
  await win.evaluate(() => window.omni.library.rescan()); await waitState((s) => s.status === 'idle' && s.tracks.length === 12, 40000);

  await win.locator('.lib-tab', { hasText: '重复歌曲' }).click(); await win.waitForSelector('.dup-page');
  await win.locator('.dup-hero-action .btn-primary').click();
  await win.waitForSelector('.dup-group', { timeout: 60000 }); await win.waitForTimeout(650);
  const dupApi = await win.evaluate(() => window.omni.library.findDuplicates());
  console.log('3) duplicates API: groups=', dupApi.groups.map((g) => `${g.title}:${g.kind}:${g.tracks.length}:${g.needsArtistConfirm ? 'pending' : 'ok'}`), '| lyric=', dupApi.lyricGroups.map((g) => `${g.title}:${g.tracks.length}`), '| copyGroups=', dupApi.artistCopyGroups.length, '| copySkipped=', dupApi.artistCopySkipped);
  assert.ok(dupApi.groups.some((g) => g.title === 'Mistake (测试)'), 'single artist duplicate should be found');
  assert.ok(dupApi.groups.some((g) => g.title === 'Duo' && g.needsArtistConfirm), 'multi artist original duplicates need confirmation');
  assert.ok(dupApi.lyricGroups.some((g) => g.title === 'one.lrc' && g.tracks.length === 2), 'identical lyrics listed as lyric duplicates');
  assert.ok(!dupApi.groups.some((g) => g.title === 'Feather'), 'artist copies not offered as normal duplicates');
  assert.ok(dupApi.artistCopyGroups.some((g) => g.title === 'Feather'));
  const pendingCount = await win.locator('.dup-group.is-pending').count(); assert.ok(pendingCount >= 1);
  assert.ok((await win.locator('.dup-skipped-note').innerText()).includes('分类副本'));
  assert.ok((await win.locator('.dup-lyrics-section').innerText()).includes('one.lrc'));
  await shot('v12-15-duplicates-lyrics-pending.png');
  await win.locator('.dup-group.is-pending .dup-confirm-btn').first().click(); await win.waitForTimeout(250);
  assert.ok(await win.locator('.dup-group.is-pending .dup-confirm-btn').count() < pendingCount);
  console.log('   pending group after user confirm now shows ', await win.locator('.dup-group').filter({ hasText: '多歌手 · 待确认' }).count(), 'pending markers remain');

  // Refresh-triggered metadata repair for a local file with missing title/artist/album.
  const missingPath = path.join(music, '高橋洋子 - 残酷な天使のテーゼ.flac'); fs.copyFileSync(LONG, missingPath); ncm.writeAudioTags(missingPath, { title: '', artist: '', album: '' });
  await win.evaluate(() => window.omni.library.rescan()); await waitState((s) => s.status === 'idle' && s.tracks.length === 13, 40000);
  await win.locator('.lib-tab', { hasText: '曲库总览' }).click(); await win.waitForSelector('.lib-overview');
  await win.locator('.page-head-actions .btn', { hasText: '刷新曲库' }).click();
  await win.waitForSelector('.meta-fill-modal', { timeout: 15000 });
  await win.waitForSelector('.mf-item .mf-candidate', { timeout: 30000 });
  const chosenCand = (await win.locator('.mf-candidate.is-selected').first().innerText()).replace(/\n/g, ' | ');
  console.log('4) metadata fill modal: items=', await win.locator('.mf-item').count(), '| selected candidate=', chosenCand.slice(0, 120));
  await shot('v12-16-metadata-fill.png');
  await win.locator('.mf-footer-actions .btn-primary').click();
  await win.waitForTimeout(800);
  if (await win.locator('.meta-fill-modal').count()) console.log('   meta modal still visible after apply:', (await win.locator('.meta-fill-modal').innerText()).slice(-500).replace(/\n/g, ' | '));
  await win.waitForSelector('.meta-fill-modal', { state: 'detached', timeout: 30000 });
  let st = await waitState((s) => { const t = s.tracks.find((x) => x.fileName === '高橋洋子 - 残酷な天使のテーゼ.flac'); return t && t.artist && t.album && t.genre === ''; }, 40000);
  st = await state(); const fixed = st.tracks.find((t) => t.fileName === '高橋洋子 - 残酷な天使のテーゼ.flac');
  console.log('   applied metadata ->', JSON.stringify({ title: fixed.title, artist: fixed.artist, album: fixed.album, pathSame: fixed.path === missingPath }));
  assert.ok(fixed.title.includes('残酷な天使') && fixed.artist.includes('高橋洋子') && fixed.album); assert.equal(fixed.path, missingPath);
  const tf = File.createFromPath(missingPath); console.log('   cover pictures after local fill=', tf.tag.pictures.length); tf.dispose();
  await waitState((s) => s.status === 'idle');

  // AI completion with a local mock (configuration via the same IPC the Settings page uses).
  mkFlac('AIHigh (feat. Guest).flac', { title: 'AIHigh (feat. Guest)', artist: 'Test Singer', album: 'Mock Album' });
  mkFlac('AILow.flac', { title: 'AILow', artist: 'Test Singer', album: 'Mock Album' });
  await win.evaluate(() => window.omni.library.rescan()); await waitState((s) => s.status === 'idle' && s.tracks.length === 15, 40000);
  await win.evaluate((port) => window.omni.ai.updateConfig({ baseUrl: 'http://127.0.0.1:' + port + '/v1', model: 'mock-cheap', apiKey: 'sk-mock-only' }), aiPort);
  await win.locator('.lib-search input').fill('AI'); await win.waitForTimeout(350);
  const aiRows = win.locator('.lib-rows .lib-row'); console.log('5) AI candidate rows in library=', await aiRows.count(), 'names=', await win.locator('.lib-rows .lib-track-title').allInnerTexts());
  assert.equal(await aiRows.count(), 2);
  await win.locator('.lib-row-head .check').click(); await win.waitForTimeout(180);
  assert.equal(await win.locator('.lib-rows .lib-row.is-selected').count(), 2);
  await win.locator('.page-head-actions .btn', { hasText: 'AI 补全信息' }).click();
  await win.waitForSelector('.confirm-card'); await win.locator('.confirm-card .btn-primary').click();
  await win.waitForSelector('.ai-result-modal', { timeout: 45000 }); await win.waitForTimeout(500);
  const aiStats = (await win.locator('.ai-result-modal .air-stats').innerText()).replace(/\n/g, ' ');
  console.log('   AI result stats:', aiStats, '| pending items=', await win.locator('.air-pending-item').count(), '| mock AI requests=', aiRequests.length);
  assert.equal(await win.locator('.air-pending-item').count(), 1);
  st = await state();
  let high = st.tracks.find((t) => t.fileName.startsWith('AIHigh'));
  let low = st.tracks.find((t) => t.fileName === 'AILow.flac');
  console.log('   AI high after auto:', JSON.stringify({ title: high.title, subtitle: high.subtitle, releaseDate: high.releaseDate, genre: high.genre, language: high.language }));
  console.log('   AI low before confirm:', JSON.stringify({ subtitle: low.subtitle, releaseDate: low.releaseDate, genre: low.genre, language: low.language }));
  assert.equal(high.title, 'AIHigh'); assert.equal(high.subtitle, 'feat. Guest'); assert.equal(high.releaseDate, '2021-06-01'); assert.equal(high.genre, '流行'); assert.equal(high.language, '英语');
  assert.equal(low.genre, '');
  await shot('v12-17-ai-result-modal.png');
  await win.locator('.ai-result-modal .air-footer .btn-primary').click(); await win.waitForTimeout(1200);
  st = await state(); low = st.tracks.find((t) => t.fileName === 'AILow.flac');
  console.log('   AI low after user confirm:', JSON.stringify({ releaseDate: low.releaseDate, genre: low.genre, language: low.language }));
  assert.equal(low.releaseDate, '2019-03-04'); assert.equal(low.genre, '民谣'); assert.equal(low.language, '英语');
  await win.locator('.ai-result-modal .modal-close').click(); await win.waitForTimeout(200);
  await win.locator('.lib-search input').fill(''); await win.waitForTimeout(150);
  console.log('V12 E2E OK');
  await app.close(); server.close();
})().catch((e) => { console.error('V12 E2E FAIL', e && e.stack || e); process.exit(1); });
