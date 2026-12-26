'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { createSettingsStore } = require('../electron/settings.cjs');
const { createAiService, extractFeatFromTitle } = require('../electron/ai.cjs');
const ncm = require('../electron/ncm.cjs'); const { readAudioMeta, fallbackFromFileName, sniffAudioContainer } = require('../electron/audio-meta.cjs');
const { createLibraryService, splitExplicitArtistParts, isAmbiguousArtistPart, buildLyricDuplicateGroups, isMusicLike } = require('../electron/library.cjs');
const mf = require('../electron/metadata-fill.cjs');
const { createConvertQueue } = require('../electron/convert-queue.cjs');
const { createHistoryStore } = require('../electron/history.cjs');
const FIX = path.join(__dirname, 'fixtures'); const LONG = path.join(FIX, 'audio-long-tone.flac'); const SAMPLE = path.join(FIX, 'sample.mp3');
const tests = []; const tempDirs = [];
function test(name, fn) { tests.push({ name, fn }); }
function tmp(prefix) { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); tempDirs.push(d); return d; }

test('settings v1.2 migration: old keepOriginal=true becomes delete-after-convert once; later user choice persists', () => {
  const root = tmp('omni-v12-settings-');
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ keepOriginal: true, theme: 'paper', concurrency: 3 }));
  let s = createSettingsStore(root);
  assert.equal(s.get().keepOriginal, false, 'old default is migrated to remove NCM after success');
  assert.equal(s.get().ncmPolicyVersion, 2);
  assert.equal(s.get().theme, 'paper', 'other settings remain');
  s.update({ keepOriginal: true });
  s = createSettingsStore(root);
  assert.equal(s.get().keepOriginal, true, 'explicit choice after migration is preserved');
  const fresh = createSettingsStore(tmp('omni-v12-fresh-'));
  assert.equal(fresh.get().keepOriginal, false, 'fresh installs default to removing NCM after success');
});

test('AI API: OpenAI-compatible request, encrypted key, JSON parsing, 6-item batches, cache and artist classification', async () => {
  const ud = tmp('omni-v12-ai-'); const safe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from('ENC:' + s), decryptString: (b) => b.toString().slice(4) };
  let calls = 0; let lastBody = null;
  const fetchImpl = async (url, opts) => {
    calls += 1; const body = JSON.parse(opts.body); lastBody = body; const system = body.messages[0].content;
    let content;
    if (system.includes('整理歌手')) content = JSON.stringify({ kind: 'group', names: ['Simon & Garfunkel'], confidence: 0.91 });
    else {
      const songs = JSON.parse(body.messages[1].content).songs;
      content = JSON.stringify({ results: songs.map((s) => ({ id: s.id, subtitle: s.need.includes('subtitle') ? 'feat. 客座' : null, releaseDate: '2020-02-03', genre: '爵士嘻哈', language: '日语', confidence: 0.93, uncertainFields: [] })) });
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '```json\n' + content + '\n```' } }], usage: { prompt_tokens: 50, completion_tokens: 40, total_tokens: 90 } }) };
  };
  const ai = createAiService({ userData: ud, safeStorage: safe, fetchImpl });
  assert.equal(ai.getConfig().configured, false);
  ai.updateConfig({ baseUrl: 'https://api.example.test/v1', model: 'cheap-model', apiKey: 'sk-secret-xyz' });
  assert.equal(ai.getConfig().configured, true);
  assert.equal(ai.getConfig().endpoint, 'https://api.example.test/v1/chat/completions');
  const raw = fs.readFileSync(path.join(ud, 'ai-config.json'), 'utf8');
  assert.ok(!raw.includes('sk-secret-xyz'), 'API key must not be stored in plaintext');
  assert.ok(raw.includes('keyEnc'));
  const items = Array.from({ length: 8 }, (_, i) => ({ id: String(i), title: 'Title ' + i, artist: 'Artist', album: 'Album', durationMs: 200000, need: ['releaseDate', 'genre', 'language'] }));
  const r1 = await ai.completeMetadata(items, { batchSize: 6 });
  assert.equal(r1.results.length, 8); assert.equal(r1.batches, 2); assert.equal(calls, 2);
  assert.equal(r1.results[0].releaseDate, '2020-02-03'); assert.equal(r1.results[0].genre, '爵士嘻哈'); assert.equal(r1.results[0].language, '日语');
  assert.equal(r1.usage.total_tokens, 180);
  assert.ok(!JSON.stringify(lastBody.messages).includes('C:\\\\'), 'no file paths are sent');
  assert.equal(lastBody.thinking, undefined, 'do not send DeepSeek-only thinking flag to arbitrary OpenAI-compatible providers');
  const before = calls; const r2 = await ai.completeMetadata(items, { batchSize: 6 });
  assert.equal(calls, before, 'identical metadata request uses cache, no new API call');
  assert.equal(r2.cachedCount, 8); assert.equal(r2.results.length, 8); assert.equal(r2.usage.total_tokens, 0);
  const f = await ai.completeMetadata([{ id: 'x', title: 'Title', artist: 'A', album: 'B', durationMs: 1000, need: ['subtitle'] }]);
  assert.equal(f.results[0].subtitle, 'feat. 客座');
  const cls = await ai.classifyArtistName('Simon & Garfunkel');
  assert.equal(cls.kind, 'group'); assert.equal(cls.confidence, 0.91); assert.equal(cls.names[0], 'Simon & Garfunkel');
  // deepseek-flash defaults to thinking mode; small metadata requests must explicitly disable it.
  ai.updateConfig({ baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' });
  await ai.completeMetadata([{ id: 'ds', title: 'DeepSeek Unique Song', artist: 'A', album: 'B', durationMs: 123456, need: ['genre'] }]);
  assert.deepEqual(lastBody.thinking, { type: 'disabled' });
  assert.equal(lastBody.model, 'deepseek-flash');
  ai.updateConfig({ clearKey: true }); assert.equal(ai.getConfig().hasKey, false);
  await assert.rejects(() => ai.completeMetadata([{ id: 'new', title: 'New', artist: '', album: '', need: ['genre'] }]), /尚未配置 AI/);
});

test('feat extraction + subtitle/date/genre/language write and read on FLAC and MP3', () => {
  assert.deepEqual(extractFeatFromTitle('Song (feat. A & B)'), { title: 'Song', subtitle: 'feat. A & B' });
  assert.deepEqual(extractFeatFromTitle('Song feat. 嘉宾'), { title: 'Song', subtitle: 'feat. 嘉宾' });
  assert.deepEqual(extractFeatFromTitle('Song [ft. X]'), { title: 'Song', subtitle: 'ft. X' });
  assert.equal(extractFeatFromTitle('Defeat'), null);
  for (const src of [LONG, SAMPLE]) {
    const dir = tmp('omni-v12-tags-'); const p = path.join(dir, 'x' + path.extname(src)); fs.copyFileSync(src, p);
    ncm.writeAudioTags(p, { subtitle: 'feat. 来宾', date: '2024-05-01', genre: '华语流行', language: '中文' });
    const m = readAudioMeta(p);
    assert.equal(m.subtitle, 'feat. 来宾'); assert.equal(m.releaseDate, '2024-05-01'); assert.equal(m.genre, '华语流行'); assert.equal(m.language, '中文');
    ncm.writeAudioTags(p, { title: 'Clean Title', artist: 'Singer / Guest', album: 'Album' });
    const m2 = readAudioMeta(p);
    assert.equal(m2.title, 'Clean Title'); assert.equal(m2.artist, 'Singer / Guest'); assert.equal(m2.album, 'Album');
    assert.equal(m2.subtitle, 'feat. 来宾');
    ncm.writeAudioTags(p, { date: '', language: '' });
    const m3 = readAudioMeta(p); assert.equal(m3.releaseDate, ''); assert.equal(m3.language, '');
  }
});

test('metadata lookup helpers: filename fallback, candidate ranking and missing-field detection', async () => {
  assert.equal(mf.buildLookupQuery({ title: 'track01', fileName: '周杰伦 - 晴天.mp3', artist: '', missingFields: ['title', 'artist', 'album'] }), '晴天 周杰伦');
  assert.equal(mf.buildLookupQuery({ title: '夜曲', artist: '周杰伦', album: '', fileName: 'x.flac', missingFields: ['album'] }), '夜曲 周杰伦');
  const fakeSearch = async (q) => ({ songs: [
    { id: 1, name: '晴天', artist: '周杰伦', album: '叶惠美', durationMs: 269000, cover: 'x' },
    { id: 2, name: '晴天 (Remix)', artist: '别人', album: '', durationMs: 200000, cover: '' },
  ] });
  const [r] = await mf.lookupMissingCandidates([{ id: 'a', title: '', artist: '', album: '', fileName: '周杰伦 - 晴天.flac', durationMs: 268000, missingFields: ['title', 'artist', 'album'] }], fakeSearch);
  assert.equal(r.query, '晴天 周杰伦'); assert.equal(r.candidates[0].id, 1);
  assert.deepEqual(mf.missingCompletionNeed({ subtitle: '', releaseDate: '', genre: '', language: '' }), ['subtitle', 'releaseDate', 'genre', 'language']);
  assert.deepEqual(mf.missingCompletionNeed({ subtitle: 'A', releaseDate: '2020', genre: '流行', language: '英语' }), []);
  assert.ok(mf.isEditableTagFile('x.flac')); assert.ok(mf.isEditableTagFile('x.MP3')); assert.ok(!mf.isEditableTagFile('x.ncm'));
  assert.equal(mf.isEditableTagFile('x.mp3', 'm4a'), false, 'sniffed M4A with a .mp3 name must not use the MP3 writer');
  assert.equal(mf.isEditableTagFile('x.mp3', 'mp3'), true);
});

test('scanner rescue: double-extension M4A sniff, placeholder-artist fallback, FLAC bitrate fallback, New Recording false positive', async () => {
  // The placeholder suffix is not part of the title, and a doubled extension is stripped.
  assert.deepEqual(fallbackFromFileName('未知歌手 - 悲伤剧情.mp3.mp3'), { artist: '', title: '悲伤剧情' });
  assert.deepEqual(fallbackFromFileName('キミ消失セカイ-未知歌手.flac'), { artist: '', title: 'キミ消失セカイ' });
  assert.deepEqual(fallbackFromFileName('壁上观-未知歌手.m4a'), { artist: '', title: '壁上观' });
  assert.deepEqual(fallbackFromFileName('壁上观 - 未知歌手.m4a'), { artist: '', title: '壁上观' });
  assert.deepEqual(fallbackFromFileName('ラブリーサマーちゃん - ベッドルームの夢 (New Recording).flac'), { artist: 'ラブリーサマーちゃん', title: 'ベッドルームの夢 (New Recording)' });
  // FLAC/M4A files need a computed bitrate fallback; readAudioMeta already scans the file size for this.
  const realMeta = readAudioMeta(LONG);
  assert.ok(realMeta.durationMs > 60000); assert.ok(realMeta.bitrate > 64000);
  assert.equal(isMusicLike({ format: 'flac', durationMs: 202882, bitrate: realMeta.bitrate, title: 'キミ消失セカイ', artist: '' }, 'C:\\m\\キミ消失セカイ-未知歌手.flac', 60, { strict: true }), true);
  assert.equal(isMusicLike({ format: 'flac', durationMs: 247333, bitrate: 900000, title: 'ベッドルームの夢 (New Recording)', artist: 'ラブリーサマーちゃん' }, 'C:\\m\\ラブリーサマーちゃん - ベッドルームの夢 (New Recording).flac', 60, { strict: true }), true, 'a legitimate (New Recording) subtitle is not junk');
  const header = tmp('omni-sniff-'); const fake = path.join(header, 'looks.mp3'); fs.writeFileSync(fake, Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom', 'latin1'), Buffer.alloc(16)]));
  const sniff = sniffAudioContainer(fake); assert.equal(sniff.format, 'm4a'); assert.equal(sniff.mime, 'audio/mp4');
  // A user-picked folder containing these awkward names must index them, not silently skip them.
  const base = tmp('omni-skip-rescue-'); const music = path.join(base, 'music'); const ud = path.join(base, 'ud'); fs.mkdirSync(music); fs.mkdirSync(ud);
  const untagged = path.join(music, 'キミ消失セカイ-未知歌手.flac'); fs.copyFileSync(LONG, untagged);
  const newRec = path.join(music, 'ラブリーサマーちゃん - ベッドルームの夢 (New Recording).flac'); fs.copyFileSync(LONG, newRec); ncm.writeAudioTags(newRec, { title: 'ベッドルームの夢 (New Recording)', artist: 'ラブリーサマーちゃん', album: 'LSC' });
  const svc = createLibraryService({ userData: ud, getSettings: () => ({ minMusicDurationSec: 60 }), trashItem: async () => {} });
  svc.addSources({ roots: [music], label: 'rescue' }); await svc.rescan();
  const snap = svc.snapshot(); assert.equal(snap.tracks.length, 2); assert.ok(snap.tracks.some((t) => t.fileName === path.basename(untagged)));
  assert.ok(snap.tracks.some((t) => t.fileName === path.basename(newRec)));
});

test('multi-artist organize: split dirs, per-artist LRC copies, AI/user ambiguity decisions, copies excluded from duplicate cleanup', async () => {
  assert.deepEqual(splitExplicitArtistParts('nujabes / Shingo2'), ['nujabes', 'Shingo2']);
  assert.deepEqual(splitExplicitArtistParts('A feat. B'), ['A', 'B']);
  assert.equal(isAmbiguousArtistPart('Simon & Garfunkel'), true);
  assert.equal(isAmbiguousArtistPart('A with B'), true, 'with may be part of a band name and must be AI/user-decided');
  assert.equal(isAmbiguousArtistPart('A × B'), true, '× may be part of a band name and must be AI/user-decided');
  assert.deepEqual(splitExplicitArtistParts('A with B'), ['A with B']);
  assert.deepEqual(splitExplicitArtistParts('A × B'), ['A × B']);
  const base = tmp('omni-v12-multi-'); const root = path.join(base, 'music'); const out = path.join(base, 'out'); const ud = path.join(base, 'ud'); fs.mkdirSync(root); fs.mkdirSync(ud);
  const multi = path.join(root, 'nujabes, Shingo2 - Feather.flac');
  fs.copyFileSync(LONG, multi); ncm.writeAudioTags(multi, { title: 'Feather', artist: 'nujabes / Shingo2', album: 'Modal Soul' });
  fs.writeFileSync(path.join(root, 'nujabes, Shingo2 - Feather.lrc'), '[00:00.00]lyrics');
  // Single-artist duplicate pair remains a normal duplicate group.
  fs.copyFileSync(SAMPLE, path.join(root, 'Annabel - Mistake.mp3')); fs.copyFileSync(SAMPLE, path.join(root, 'Annabel - Mistake (copy).mp3'));
  fs.writeFileSync(path.join(root, 'Annabel - Mistake.lrc'), '[00:00.00]mistake lyrics');
  fs.writeFileSync(path.join(root, 'Annabel - Mistake (copy).lrc'), '[00:00.00]mistake lyrics');
  // Ambiguous & names: one made-up pair for AI/user classification.
  const amb = path.join(root, 'Alpha & Beta - Joint.flac'); fs.copyFileSync(LONG, amb); ncm.writeAudioTags(amb, { title: 'Joint', artist: 'Alpha & Beta', album: 'Together' });
  // Identical orphan LRC files belonging to no track (or to different songs) must NOT be grouped.
  fs.writeFileSync(path.join(root, 'one.lrc'), '[00:00.00]same'); fs.writeFileSync(path.join(root, 'two.lrc'), '[00:00.00]same');
  let classifyCalls = 0; const classifyArtist = async (name) => {
    classifyCalls += 1;
    if (name === 'Alpha & Beta') return { kind: 'uncertain', names: [name], confidence: 0.4 };
    return { kind: 'uncertain', names: [name], confidence: 0.2 };
  };
  const trashed = []; const svc = createLibraryService({ userData: ud, getSettings: () => ({ minMusicDurationSec: 60 }), trashItem: async (p) => { trashed.push(p); fs.unlinkSync(p); }, classifyArtist });
  svc.addSources({ roots: [root], label: 'v12' }); await svc.rescan();
  let snap = svc.snapshot(); assert.equal(snap.tracks.length, 4); assert.equal(snap.lyrics.length, 5);
  const feather = snap.tracks.find((t) => t.title === 'Feather'); assert.ok(feather.lyricPath);
  const analyzed = await svc.analyzeArtists(snap.tracks.map((t) => t.artist));
  assert.equal(analyzed.pending.length, 1); assert.equal(analyzed.pending[0].token, 'Alpha & Beta'); assert.equal(classifyCalls, 1);
  await assert.rejects(() => svc.organize({ mode: 'artist', action: 'copy', targetDir: out }), /歌手组合尚未确认/);
  svc.setArtistDecisions([{ token: 'Alpha & Beta', split: true }]);
  const analyzed2 = await svc.analyzeArtists(snap.tracks.map((t) => t.artist));
  assert.equal(analyzed2.pending.length, 0, 'user decision is remembered');
  const copyRes = await svc.organize({ mode: 'artist', action: 'copy', targetDir: out, addTargetToLibrary: true });
  assert.equal(copyRes.failed, 0); assert.equal(copyRes.lyricCopied, 4, 'feather lyric copied to both artist folders + two Annabel lyrics');
  assert.ok(fs.existsSync(path.join(out, 'nujabes', 'Feather.flac')) || fs.existsSync(path.join(out, 'nujabes', 'nujabes, Shingo2 - Feather.flac')));
  assert.ok(fs.existsSync(path.join(out, 'nujabes', '歌词', 'nujabes, Shingo2 - Feather.lrc')));
  assert.ok(fs.existsSync(path.join(out, 'Shingo2', '歌词', 'nujabes, Shingo2 - Feather.lrc')));
  assert.ok(fs.existsSync(path.join(out, 'Alpha', 'Alpha & Beta - Joint.flac')));
  assert.ok(fs.existsSync(path.join(out, 'Beta', 'Alpha & Beta - Joint.flac')));
  assert.equal(fs.existsSync(path.join(out, 'Alpha & Beta')), false);
  snap = svc.snapshot(); assert.ok(snap.artistCopies.length >= 4);
  const dup = await svc.findDuplicates();
  assert.ok(dup.groups.some((g) => g.title === 'Mistake (测试)' && g.tracks.length >= 2), 'single-artist duplicates still found');
  assert.ok(dup.artistCopyGroups.length >= 1, 'multi-artist copies are classified separately');
  assert.ok(!dup.groups.some((g) => g.title === 'Feather'), 'multi-artist copy groups are not offered for normal cleanup');
  assert.ok(!dup.groups.some((g) => g.title === 'Feather' && !g.needsArtistConfirm));
  assert.ok(dup.lyricGroups.some((g) => g.title.includes('Annabel - Mistake') && g.tracks.length >= 2), 'same-song identical .lrc files are reported separately');
  assert.ok(!dup.lyricGroups.some((g) => g.title === 'one.lrc'), 'identical text on unrelated songs must not be treated as duplicate lyrics');
  // cleanup of one lyric copy via trashFiles is allowed now
  const lg = dup.lyricGroups.find((g) => g.title.includes('Annabel - Mistake'));
  const rm = lg.tracks.find((t) => t.key !== lg.suggestedKeepKey);
  const rr = await svc.trashFiles([rm.path]); assert.equal(rr.trashed.length, 1); assert.equal(trashed.includes(rm.path), true);
});

test('queue per-item deleteSourceAfter removes NCM after success even when the global keepOriginal setting is on', async () => {
  const root = tmp('omni-v12-del-'); const out = path.join(root, 'out'); fs.mkdirSync(out);
  const src = path.join(FIX, 'e2e-src', '市川淳 - ヨスガノソラ メインテーマ -願い-.ncm'); const copy = path.join(root, 'copy.ncm'); fs.copyFileSync(src, copy);
  const settings = createSettingsStore(root, { outputDirMode: 'custom', customOutputDir: out, keepOriginal: true, conflictPolicy: 'rename', lyricsMode: 'off', concurrency: 1 });
  const trashed = []; let last = null;
  const q = createConvertQueue({ settings, history: createHistoryStore(root), trashPath: async (p) => { trashed.push(p); }, onUpdate: (s) => { last = s; } });
  const job = q.start([{ key: 'one', sourcePath: copy, title: 'One', artist: 'Singer', format: 'flac', deleteSourceAfter: true, overrides: { title: '补全后的标题', artist: '歌手', album: '专辑' } }]);
  await q.waitForIdle();
  assert.equal(last.status, 'completed'); assert.equal(last.items.one.status, 'success'); assert.equal(last.items.one.sourceRemoved, true);
  assert.deepEqual(trashed, [copy]); assert.ok(fs.existsSync(last.items.one.outputPath)); assert.equal(last.items.one.meta.title, '补全后的标题'); assert.equal(job.jobId, last.jobId);
});

test('release-date resolver: strict title+artist+duration match, rejects ties/wrong artist', async () => {
  let calls = 0; const getDate = async () => { calls += 1; return { date: '2020-12-31', source: 'album' }; };
  const s = (o = {}) => ({ id: 1, name: 'Song', artist: 'A / B', album: 'X', albumId: 9, durationMs: 200000, ...o });
  const target = { title: 'Song', artist: 'A / B', durationMs: 200000 };
  let out = await mf.lookupReleaseDate(target, async () => ({ songs: [s()] }), getDate);
  assert.equal(out.date, '2020-12-31'); assert.equal(calls, 1);
  out = await mf.lookupReleaseDate(target, async () => ({ songs: [s({ artist: 'Someone Else' })] }), getDate);
  assert.equal(out, null, 'same title but wrong artist must not be auto-filled');
  out = await mf.lookupReleaseDate(target, async () => ({ songs: [s(), s({ id: 2 })] }), getDate);
  assert.equal(out, null, 'equal top scores are ambiguous and rejected');
  out = await mf.lookupReleaseDate(target, async () => ({ songs: [s({ durationMs: 260000 })] }), getDate);
  assert.equal(out, null, 'large duration conflict is rejected');
  assert.equal(calls, 1, 'date API called only for the strict match');
});

(async () => {
  let failed = 0; const started = Date.now();
  for (const t of tests) {
    const s = Date.now();
    try { await t.fn(); console.log(`  ✓ ${t.name} (${Date.now() - s} ms)`); }
    catch (err) { failed += 1; console.error(`  ✗ ${t.name}`); console.error(err && err.stack ? err.stack : err); }
  }
  for (const dir of tempDirs) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
  console.log(`\n${tests.length - failed}/${tests.length} v1.2 tests passed in ${((Date.now() - started) / 1000).toFixed(1)}s${failed ? ' — FAILED' : ''}`);
  process.exit(failed ? 1 : 0);
})();
