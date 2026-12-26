'use strict';

/* Core regression tests. Run with: npm test */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');

const ncm = require('../electron/ncm.cjs');
const { createSettingsStore } = require('../electron/settings.cjs');
const { createHistoryStore } = require('../electron/history.cjs');
const { createConvertQueue } = require('../electron/convert-queue.cjs');
const { scanPaths } = require('../electron/scan.cjs');
const { createNeteaseService } = require('../electron/netease.cjs');

const ROOT = path.join(__dirname, '..');
const FIX = path.join(__dirname, 'fixtures');
const SRC = path.join(FIX, 'e2e-src');
const MYGO = path.join(__dirname, 'fixtures', 'e2e-src', '市川淳 - ヨスガノソラ メインテーマ -願い-.ncm');
const GD = path.join(__dirname, 'fixtures', 'e2e-src', '广东雨神 - 广东十年爱情故事.ncm');
const NCM_A = path.join(SRC, '市川淳 - ヨスガノソラ メインテーマ -願い-.ncm');
const NCM_B = path.join(SRC, '广东雨神 - 广东十年爱情故事.ncm');
const NCM_C = path.join(SRC, 'Seto - luv u 2.ncm');
const HAS_FFMPEG = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }
const tempDirs = [];
function tmp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
function md5Decoded(filePath) {
  return execFileSync('ffmpeg', ['-v', 'error', '-i', filePath, '-map', '0:a:0', '-f', 'md5', '-'], { encoding: 'utf8' }).trim();
}

test('NCM header parser reads FLAC and MP3 containers + cover', async () => {
  const f = ncm.parseNcmHeader(MYGO);
  assert.equal(f.format, 'flac');
  assert.equal(f.title, 'ヨスガノソラ メインテーマ -願い-');
  assert.equal(f.artist, '市川淳');
  assert.equal(f.album, '『ヨスガノソラ』オリジナルサウンドトラック-New-');
  assert.equal(f.durationMs, 99400);
  assert.equal(f.cover.mime, 'image/jpeg');
  assert.ok(f.cover.data.length > 10000);
  assert.ok(f.audioStart + f.audioSize === f.fileSize);

  const mp3 = ncm.parseNcmHeader(GD);
  assert.equal(mp3.format, 'mp3');
  assert.equal(mp3.title, '广东十年爱情故事');
  assert.equal(mp3.artist, '广东雨神');
  assert.ok(mp3.audioSize > 1000000);

  const bad = path.join(tmp('omni-bad-'), 'fake.ncm');
  fs.writeFileSync(bad, 'this is not an NCM file, only a test'.padEnd(100, '!'));
  assert.throws(() => ncm.parseNcmHeader(bad), /不是有效的网易云 NCM/);
});

test('Streaming decryption + tags + cover produces a decodable FLAC with expected metadata', async () => {
  const dir = tmp('omni-dec-');
  const out = path.join(dir, 'out.flac');
  const h = ncm.parseNcmHeader(MYGO);
  let progressCalls = 0;
  let lastProgress = 0;
  await ncm.decryptAudio(h, out, { onProgress: (p) => { progressCalls += 1; lastProgress = p; } });
  assert.equal(fs.statSync(out).size, h.audioSize);
  assert.ok(progressCalls > 3);
  assert.equal(lastProgress, 1);
  ncm.writeAudioTags(out, { title: h.title, artist: h.artist, album: h.album, cover: h.cover, lyrics: '[00:00.00]测试歌词' });
  const { File } = require('node-taglib-sharp');
  const f = File.createFromPath(out);
  assert.equal(f.tag.title, 'ヨスガノソラ メインテーマ -願い-');
  assert.deepEqual(f.tag.performers, ['市川淳']);
  assert.equal(f.tag.album, '『ヨスガノソラ』オリジナルサウンドトラック-New-');
  assert.equal(f.tag.pictures.length, 1);
  assert.equal(f.tag.xiphComment.lyrics, '[00:00.00]测试歌词');
  f.dispose();
  const info = ncm.readAudioInfo(out);
  assert.equal(info.container, 'flac');
  assert.equal(info.sampleRate, 44100);
  assert.equal(info.bitsPerSample, 16);
  assert.equal(info.channels, 2);
  assert.ok(info.bitrate > 500000);
  if (HAS_FFMPEG) {
    assert.match(md5Decoded(out), /^MD5=[0-9a-f]{32}$/, 'decrypted FLAC must decode cleanly');
  }
});

test('Queue: batch conversion, tags override, lyrics embed + copy, history', async () => {
  const root = tmp('omni-q-'); const out = path.join(root, 'out'); fs.mkdirSync(out);
  const settings = createSettingsStore(root, {
    downloadDir: root, outputDirMode: 'custom', customOutputDir: out,
    conflictPolicy: 'rename', lyricsMode: 'both', concurrency: 3, keepOriginal: true,
  });
  const history = createHistoryStore(root);
  let last = null; let updates = 0;
  const q = createConvertQueue({ settings, history, trashPath: async () => {}, onUpdate: (s) => { last = s; updates += 1; } });
  const hA = ncm.parseNcmHeader(NCM_A); const hB = ncm.parseNcmHeader(NCM_B);
  const items = [
    { key: 'a', sourcePath: NCM_A, title: hA.title, artist: hA.artist, format: hA.format, overrides: { title: '自定义标题', artist: '自定义歌手', album: '自定义专辑' } },
    { key: 'b', sourcePath: NCM_B, title: hB.title, artist: hB.artist, format: hB.format },
    { key: 'c', sourcePath: NCM_C, title: 'luv u 2', artist: 'Seto', format: 'flac' },
  ];
  q.start(items);
  await q.waitForIdle();
  assert.equal(last.status, 'completed');
  assert.equal(last.completed, 3);
  assert.equal(last.failed, 0);
  assert.equal(last.skipped, 0);
  assert.ok(updates >= 3);
  assert.equal(Object.keys(last.items).length, 3);
  for (const it of Object.values(last.items)) {
    assert.equal(it.status, 'success');
    assert.ok(fs.existsSync(it.outputPath));
    assert.ok(it.audio && it.audio.durationMs > 0);
  }
  const outA = last.items.a.outputPath; const outB = last.items.b.outputPath;
  assert.ok(outA.endsWith('市川淳 - ヨスガノソラ メインテーマ -願い-.flac'));
  assert.ok(outB.endsWith('广东雨神 - 广东十年爱情故事.mp3'));
  assert.ok(fs.existsSync(path.join(out, '广东雨神 - 广东十年爱情故事.lrc')));
  assert.ok(fs.existsSync(path.join(out, '市川淳 - ヨスガノソラ メインテーマ -願い-.lrc')));
  const { File } = require('node-taglib-sharp');
  let f = File.createFromPath(outA);
  assert.equal(f.tag.title, '自定义标题');
  assert.deepEqual(f.tag.performers, ['自定义歌手']);
  assert.equal(f.tag.album, '自定义专辑');
  assert.equal(f.tag.pictures.length, 1);
  assert.ok((f.tag.xiphComment.lyrics || '').length > 20);
  f.dispose();
  f = File.createFromPath(outB);
  assert.equal(f.tag.title, hB.title);
  assert.equal(f.tag.pictures.length, 1);
  assert.ok((f.tag.lyrics || '').length > 20);
  f.dispose();
  assert.equal(history.list().length, 3);
  assert.ok(history.list().every((x) => x.action === 'convert' && x.status === 'success'));
  if (HAS_FFMPEG) md5Decoded(outA);

  // conflict skip
  settings.update({ conflictPolicy: 'skip' });
  q.start([items[0]]);
  await q.waitForIdle();
  assert.equal(last.completed, 0); assert.equal(last.skipped, 1);
  assert.equal(last.items.a.status, 'skipped');
  assert.match(last.items.a.warning, /跳过/);
  assert.equal(history.list()[0].status, 'skipped');

  // conflict overwrite
  settings.update({ conflictPolicy: 'overwrite' });
  q.start([items[1]]);
  await q.waitForIdle();
  assert.equal(last.completed, 1); assert.equal(last.failed, 0);
  assert.ok(fs.existsSync(outB));
  assert.equal(history.list()[0].status, 'success');
  if (HAS_FFMPEG) md5Decoded(outB);
});

test('Queue: keepOriginal=false moves source to recycle bin callback; failures recorded', async () => {
  const root = tmp('omni-q2-'); const out = path.join(root, 'out'); fs.mkdirSync(out);
  const src = path.join(root, 'src'); fs.mkdirSync(src);
  const copied = path.join(src, '市川淳 - ヨスガノソラ メインテーマ -願い-.ncm');
  fs.copyFileSync(NCM_A, copied);
  fs.copyFileSync(path.join(SRC, '市川淳 - ヨスガノソラ メインテーマ -願い-.lrc'), path.join(src, '市川淳 - ヨスガノソラ メインテーマ -願い-.lrc'));
  const settings = createSettingsStore(root, {
    downloadDir: root, outputDirMode: 'custom', customOutputDir: out, conflictPolicy: 'rename', lyricsMode: 'copy', concurrency: 2, keepOriginal: false,
  });
  const history = createHistoryStore(root);
  const trashed = [];
  let last = null;
  const q = createConvertQueue({ settings, history, trashPath: async (p) => { trashed.push(p); }, onUpdate: (s) => { last = s; } });
  q.start([{ key: 'copied', sourcePath: copied, title: 't', artist: 'a', format: 'flac' }]);
  await q.waitForIdle();
  assert.equal(last.completed, 1);
  assert.equal(last.items.copied.status, 'success');
  assert.equal(last.items.copied.sourceRemoved, true);
  assert.deepEqual(trashed, [copied]);
  assert.equal(last.items.copied.warning, '');

  const missing = path.join(root, 'not-there.ncm');
  q.start([{ key: 'missing', sourcePath: missing, title: '缺失歌曲', artist: '测试', format: 'flac' }]);
  await q.waitForIdle();
  assert.equal(last.failed, 1);
  assert.match(last.items.missing.error, /源文件不存在/);
  assert.equal(history.list()[0].status, 'failed');
  assert.match(history.list()[0].error, /源文件不存在/);
  // now create it and retry the same key -> should succeed
  fs.copyFileSync(NCM_A, missing);
  q.start([{ key: 'missing', sourcePath: missing, title: '缺失歌曲', artist: '测试', format: 'flac' }]);
  await q.waitForIdle();
  assert.equal(last.completed, 1); assert.equal(last.failed, 0);
  assert.ok(fs.existsSync(out + '\\' + 'not-there.flac'));
});

test('Queue: cancellation aborts in-flight decrypt and cleans temporary files', async () => {
  const root = tmp('omni-q3-'); const out = path.join(root, 'out'); fs.mkdirSync(out);
  const settings = createSettingsStore(root, {
    downloadDir: root, outputDirMode: 'custom', customOutputDir: out, conflictPolicy: 'rename', lyricsMode: 'off', concurrency: 1, keepOriginal: true,
  });
  const history = createHistoryStore(root);
  let last = null; let cancelled = false;
  const q = createConvertQueue({
    settings, history, trashPath: async () => {},
    onUpdate: (s) => { last = s; },
  });
  const job = q.start([
    { key: 'big', sourcePath: path.join(SRC, 'trxxshed,Philichordia,a l e x - Azure Skies.ncm'), title: 'Azure Skies', artist: 'trxxshed / Philichordia / a l e x', format: 'flac' },
    { key: 'x', sourcePath: NCM_C, title: 'luv u 2', artist: 'Seto', format: 'flac' },
  ]);
  // Cancel while the worker is still in the middle of its asynchronous
  // decryption (timer/FS callbacks have not let the very fast fixture finish).
  await new Promise((resolve) => setTimeout(resolve, 0));
  cancelled = q.cancel(job.jobId);
  await q.waitForIdle();
  assert.equal(cancelled, true, 'cancellation should be triggered while decrypting');
  assert.equal(last.status, 'cancelled');
  assert.equal(last.items.big.status, 'cancelled');
  assert.equal(last.items.x.status, 'cancelled');
  assert.ok(last.cancelled >= 1);
  const leftovers = fs.readdirSync(out).filter((n) => n.includes('.omni-'));
  assert.deepEqual(leftovers, []);
  assert.equal(history.list().length, 0, 'cancelled tasks are not recorded as successes/failures');
  assert.equal(last.finishedAt > 0, true);
});

test('Scanner walks nested folders, tolerates broken NCM files and caches covers', async () => {
  const root = tmp('omni-scan-'); const music = path.join(root, '音乐'); const nested = path.join(music, '子目录', '更深一层'); fs.mkdirSync(nested, { recursive: true });
  const good = path.join(nested, '市川淳 - ヨスガノソラ メインテーマ -願い-.ncm');
  fs.copyFileSync(NCM_A, good);
  fs.writeFileSync(path.join(nested, '坏文件.ncm'), 'broken');
  fs.writeFileSync(path.join(music, '说明.txt'), 'not music');
  const userData = path.join(root, 'data');
  const res = await scanPaths({ paths: [music, good, path.join(music, '说明.txt')], userData });
  assert.equal(res.items.length, 2, 'nested NCM files found once each (deduplicated)');
  const goodItem = res.items.find((x) => x.sourcePath === good);
  const badItem = res.items.find((x) => x.fileName === '坏文件.ncm');
  assert.ok(goodItem && goodItem.format === 'flac' && goodItem.title.includes('ヨスガノソラ'));
  assert.ok(goodItem.hasLyric === false); // fixture in e2e-src has a sibling .lrc? copied only ncm here
  assert.ok(goodItem.coverPath && fs.existsSync(goodItem.coverPath));
  assert.ok(badItem && badItem.error);
  assert.equal(res.ignoredFiles, 1);
});

// ---------------------------------------------------------------------------
// NetEase service tests using a mocked NeteaseCloudMusicApi module + a local
// HTTP server for real byte-stream downloads. This exercises the logged-in
// flow (QR success, cookie encryption, playlists) without a human account.
// ---------------------------------------------------------------------------
const fakeState = {
  polls: 0, calls: [], songUrl: null, songType: 'mp3', songLevel: 'exhigh', songBr: 320000, songFreeTrial: null,
  ncmBytes: null,
};
const fakeApi = {
  async login_qr_key() { return { status: 200, cookie: ['NMTID=testnmt; Path=/'], body: { code: 200, data: { unikey: 'mock-unikey-001' } } }; },
  async login_qr_create({ key }) { return { status: 200, body: { code: 200, data: { qrurl: `https://music.163.com/login?codekey=${key}`, qrimg: 'data:image/png;base64,AAAA' } } }; },
  async login_qr_check({ key }) {
    fakeState.polls += 1;
    if (fakeState.polls < 2) return { status: 200, cookie: [], body: { code: 801, message: '等待扫码' } };
    return { status: 200, cookie: ['MUSIC_U=mock-cookie-value; Path=/; HttpOnly', '__csrf=mockcsrf; Path=/'], body: { code: 803, message: '授权登录成功' } };
  },
  async user_account({ cookie }) {
    fakeState.calls.push({ fn: 'user_account', cookie: String(cookie || '') });
    const ok = String(cookie || '').includes('MUSIC_U=mock-cookie-value');
    return { status: 200, cookie: [], body: ok ? { code: 200, account: { id: 1 }, profile: { userId: 1, nickname: '测试用户', avatarUrl: 'http://example.com/a.jpg', vipType: 11, redVipLevel: 3 } } : { code: 200, account: null, profile: null } };
  },
  async user_detail({ uid }) {
    fakeState.calls.push({ fn: 'user_detail', uid: Number(uid) });
    if (Number(uid) === 1) {
      return { status: 200, cookie: [], body: { code: 200, profile: { userId: 1, nickname: '公开用户', avatarUrl: 'http://example.com/pub-avatar.jpg', signature: '公开签名', vipType: 0, redVipLevel: 0 } } };
    }
    return { status: 200, cookie: [], body: { code: 200 } };
  },
  async user_playlist({ uid, cookie }) {
    fakeState.calls.push({ fn: 'user_playlist', cookie: String(cookie || '') });
    const ok = String(cookie || '').includes('MUSIC_U=mock-cookie-value');
    if (ok) return { status: 200, cookie: [], body: { code: 200, playlist: [{ id: 101, name: '我喜欢的音乐', coverImgUrl: 'http://example.com/pl.jpg', trackCount: 2, creator: { nickname: '测试用户' }, subscribed: false, specialType: 5 }] } };
    if (!cookie && Number(uid) === 1) {
      return { status: 200, cookie: [], body: { code: 200, playlist: [{ id: 202, name: '公开歌单', coverImgUrl: 'http://example.com/pub.jpg', trackCount: 5, creator: { userId: 1, nickname: '公开用户' }, subscribed: false }] } };
    }
    return { status: 200, cookie: [], body: { code: 200, playlist: [] } };
  },
  async playlist_track_all({ cookie }) {
    return { status: 200, cookie: [], body: { code: 200, songs: [
      { id: 1, name: '测试歌曲一', ar: [{ name: '歌手A' }], al: { name: '专辑A', picUrl: 'http://example.com/c.jpg' }, dt: 200000, fee: 0 },
      { id: 2, name: '测试歌曲二', ar: [{ name: '歌手B' }, { name: '歌手C' }], al: { name: '专辑B' }, dt: 180000, fee: 8 },
    ] } };
  },
  async cloudsearch() {
    return { status: 200, cookie: [], body: { code: 200, result: { songCount: 2, songs: [{ id: 1, name: '测试歌曲一', ar: [{ name: '歌手A' }], al: { name: '专辑A' }, dt: 200000, fee: 0 }] } } };
  },
  async song_url_v1({ id, cookie }) {
    const ok = Boolean(fakeState.songUrl);
    return { status: 200, cookie: [], body: { code: 200, data: [{ id, url: fakeState.songUrl, type: fakeState.songType, br: fakeState.songBr, size: 1, level: fakeState.songLevel, code: ok ? 200 : -105, freeTrialInfo: fakeState.songFreeTrial }] } };
  },
  async song_download_url_v1({ id }) {
    return { status: 200, cookie: [], body: { code: 200, data: { id, url: null, code: -105, freeTrialInfo: null } } };
  },
};
const apiPath = require.resolve('NeteaseCloudMusicApi');
require.cache[apiPath] = { id: apiPath, filename: apiPath, loaded: true, exports: fakeApi, children: [], paths: [] };

const mockSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from('OMNITESTENC:' + Buffer.from(s, 'utf8').toString('base64')),
  decryptString: (buf) => {
    const s = buf.toString('utf8');
    assert.ok(s.startsWith('OMNITESTENC:'), 'session cookie must be stored encrypted');
    return Buffer.from(s.slice('OMNITESTENC:'.length), 'base64').toString('utf8');
  },
};

test('NetEase: mocked QR login, encrypted session restore, playlists and search', async () => {
  const root = tmp('omni-net-'); const dl = path.join(root, 'dl'); fs.mkdirSync(dl);
  const settings = createSettingsStore(root, { downloadDir: dl, quality: 'exhigh', downloadDecode: true, downloadConcurrency: 1, conflictPolicy: 'rename' });
  const history = createHistoryStore(root);
  let s = createNeteaseService({ userData: root, settings, history, safeStorage: mockSafeStorage, onDownloadUpdate: () => {}, onSessionChange: () => {} });
  assert.equal((await s.getSession({ refresh: true })).loggedIn, false);
  const qr = await s.qrCreate();
  assert.equal(qr.key, 'mock-unikey-001');
  assert.ok(qr.qrDataUrl.startsWith('data:image/png'));
  assert.equal((await s.qrCheck(qr.key)).code, 801);
  const ok = await s.qrCheck(qr.key);
  assert.equal(ok.code, 803);
  assert.equal(ok.session.loggedIn, true);
  assert.equal(ok.session.profile.nickname, '测试用户');
  const saved = fs.readFileSync(path.join(root, 'netease-session.json'), 'utf8');
  assert.ok(saved.includes('cookieEnc'));
  assert.ok(!saved.includes('mock-cookie-value'), 'raw cookie must not be written to disk');

  // a fresh service instance restores the encrypted session without another QR scan
  s = createNeteaseService({ userData: root, settings, history, safeStorage: mockSafeStorage, onDownloadUpdate: () => {}, onSessionChange: () => {} });
  const restored = await s.getSession({ refresh: true });
  assert.equal(restored.loggedIn, true);
  assert.equal(restored.profile.userId, 1);
  const pls = await s.getPlaylists();
  assert.equal(pls.length, 1);
  assert.equal(pls[0].name, '我喜欢的音乐');
  assert.equal(pls[0].cover, 'https://example.com/pl.jpg');
  assert.equal(pls[0].trackCount, 2);
  const tr = await s.getPlaylistTracks(101, { limit: 100, offset: 0 });
  assert.equal(tr.songs.length, 2);
  assert.equal(tr.songs[1].artist, '歌手B / 歌手C');
  assert.equal(tr.songs[1].kind, 'VIP');
  const sr = await s.search('测试', { limit: 5 });
  assert.equal(sr.total, 2);
  assert.equal(sr.songs[0].name, '测试歌曲一');
  assert.ok(fakeState.calls.some((c) => c.fn === 'user_playlist' && c.cookie.includes('MUSIC_U=mock-cookie-value')));
  await s.logout();
  assert.equal((await s.getSession({ refresh: false })).loggedIn, false);
  const pub = await s.getUser(1);
  assert.equal(pub.profile.nickname, '公开用户');
  assert.equal(pub.profile.userId, 1);
  assert.equal(pub.profile.signature, '公开签名');
  assert.equal(pub.playlists.length, 1);
  assert.equal(pub.playlists[0].id, 202);
  assert.equal(pub.playlists[0].name, '公开歌单');
  assert.equal(pub.playlists[0].creatorId, 1);
  assert.equal(pub.playlists[0].cover, 'https://example.com/pub.jpg');
  await assert.rejects(() => s.getUser(999), /没有找到这个网易云用户/);
  await assert.rejects(() => s.getUser('abc'), /正确的网易云用户数字 ID/);
  await new Promise((r) => setTimeout(r, 20));
});

test('NetEase: downloads plain audio and encrypted NCM with/without decoding, plus failures', async () => {
  const root = tmp('omni-net-dl-'); const dl = path.join(root, 'dl'); fs.mkdirSync(dl);
  const mp3Sample = path.join(FIX, 'sample.mp3');
  const ncmSample = NCM_B; // 广东雨神 - 广东十年爱情故事.ncm (MP3 inside)
  const server = http.createServer((req, res) => {
    if (req.url === '/song.mp3') { const st = fs.statSync(mp3Sample); res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': st.size }); fs.createReadStream(mp3Sample).pipe(res); }
    else if (req.url === '/song.ncm') { const st = fs.statSync(ncmSample); res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': st.size }); fs.createReadStream(ncmSample).pipe(res); }
    else { res.writeHead(404); res.end('no'); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const settings = createSettingsStore(root, { downloadDir: dl, quality: 'exhigh', downloadDecode: true, downloadConcurrency: 1, conflictPolicy: 'rename' });
    const history = createHistoryStore(root);
    let last = null;
    const s = createNeteaseService({ userData: root, settings, history, safeStorage: mockSafeStorage, onDownloadUpdate: (x) => { last = x; }, onSessionChange: () => {} });
    // log in through the mocked QR flow
    const qr = await s.qrCreate(); await s.qrCheck(qr.key); fakeState.polls = 0; // reset so next login in fresh service also works without real network
    // The previous qrCheck consumed the first (801) poll; next is 803 only if polls >= 2.
    // Force logged in state via a fresh flow in this service instance:
    // (createNeteaseService reads session from disk only; so re-create after persisting a session.)
    // Simpler: read session stored by calling login again through a new instance is covered above; here use anonymous for the first download.
    await s.logout();

    fakeState.songUrl = `${base}/song.mp3`; fakeState.songType = 'mp3'; fakeState.songLevel = 'exhigh'; fakeState.songBr = 320000; fakeState.songFreeTrial = null;
    s.startDownload([{ id: 1, name: '测试歌曲一', artist: '歌手A', album: '专辑A', durationMs: 200000, cover: '' }]);
    await s.waitForDownloads();
    assert.equal(last.status, 'completed', JSON.stringify(last));
    assert.equal(last.completed, 1); assert.equal(last.failed, 0);
    const item = Object.values(last.items)[0];
    assert.equal(item.status, 'success');
    assert.equal(item.format, 'mp3');
    assert.equal(item.bytes, fs.statSync(mp3Sample).size);
    assert.ok(item.outputPath.endsWith('歌手A - 测试歌曲一.mp3'));
    assert.ok(fs.existsSync(item.outputPath));
    assert.ok((await s.getDownloadState()).jobId);
    assert.equal(history.list()[0].action, 'download');
    assert.equal(history.list()[0].status, 'success');

    // failure due to no download rights
    fakeState.songUrl = null;
    s.startDownload([{ id: 2, name: '没有权益的歌', artist: '歌手B', album: '专辑B', durationMs: 1000, cover: '' }]);
    await s.waitForDownloads();
    assert.equal(last.failed, 1);
    const failed = Object.values(last.items)[0];
    assert.match(failed.error, /权益|下载地址/);
    assert.equal(history.list()[0].status, 'failed');
    assert.ok(history.list()[0].error.length > 0);

    // encrypted NCM download -> auto decode
    fakeState.songUrl = `${base}/song.ncm`; fakeState.songType = 'flac'; fakeState.songLevel = 'lossless'; fakeState.songBr = 0;
    s.startDownload([{ id: 2, name: '加密歌曲', artist: '测试歌手', album: '测试专辑', durationMs: 214000, cover: '' }]);
    await s.waitForDownloads();
    assert.equal(last.completed, 1, JSON.stringify(last));
    let it = Object.values(last.items)[0];
    assert.equal(it.status, 'success');
    assert.equal(it.format, 'mp3');
    assert.ok(it.outputPath.endsWith('.mp3'));
    assert.match(it.warning, /自动解码/);
    assert.ok(fs.existsSync(it.outputPath));
    assert.equal(fs.statSync(it.outputPath).size > 1000, true);
    const { File } = require('node-taglib-sharp');
    let f = File.createFromPath(it.outputPath);
    assert.equal(f.tag.title, '广东十年爱情故事');
    assert.equal(f.tag.pictures.length, 1);
    f.dispose();
    if (HAS_FFMPEG) md5Decoded(it.outputPath);

    // encrypted NCM download -> decode disabled -> save as .ncm
    settings.update({ downloadDecode: false });
    s.startDownload([{ id: 3, name: '保留原文件', artist: '测试歌手', album: '测试专辑', durationMs: 214000, cover: '' }]);
    await s.waitForDownloads();
    assert.equal(last.completed, 1, JSON.stringify(last));
    it = Object.values(last.items)[0];
    assert.equal(it.format, 'ncm');
    assert.ok(it.outputPath.endsWith('.ncm'));
    assert.equal(fs.statSync(it.outputPath).size, fs.statSync(ncmSample).size);
    assert.match(it.warning, /未解码/);
    assert.equal(history.list()[0].status, 'success');
    assert.equal(history.list()[0].format, 'ncm');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

(async () => {
  let failed = 0;
  const startedAt = Date.now();
  for (const t of tests) {
    const s = Date.now();
    try {
      await t.fn();
      console.log(`  ✓ ${t.name} (${Date.now() - s} ms)`);
    } catch (err) {
      failed += 1;
      console.error(`  ✗ ${t.name}`);
      console.error(err && err.stack ? err.stack : err);
    }
  }
  for (const dir of tempDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  console.log(`\n${tests.length - failed}/${tests.length} tests passed in ${((Date.now() - startedAt) / 1000).toFixed(1)}s${failed ? ' — FAILED' : ''}`);
  process.exit(failed ? 1 : 0);
})();
