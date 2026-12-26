'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const {
  createLibraryService, matchSongs, normalizeText, normalizeArtistTokens, artistsOverlap, isMusicLike,
  computeRenamePlan, buildDuplicateGroups, suggestKeep, qualityScore, formatSummary, sanitizeFileName,
} = require('../electron/library.cjs');
const { runDiscovery, shouldSkipDir } = require('../electron/discovery.cjs');
const { createSettingsStore, ALLOWED_THEMES } = require('../electron/settings.cjs');
const FIX = path.join(__dirname, 'fixtures');
const SRC = path.join(FIX, 'e2e-src');
const LONG = path.join(FIX, 'audio-long-tone.flac');
const SHORT = path.join(FIX, 'audio-short-notice.flac');
const JUNK = path.join(FIX, 'audio-junk-recording.flac');
const SAMPLE = path.join(FIX, 'sample.mp3');
const NCM = path.join(SRC, '广东雨神 - 广东十年爱情故事.ncm');
const tests = []; const tempDirs = [];
function test(name, fn) { tests.push({ name, fn }); }
function tmp(prefix) { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); tempDirs.push(d); return d; }

test('settings: v1.1 defaults, theme whitelist and min duration clamping/tolerant merge', () => {
  assert.equal(ALLOWED_THEMES.length, 6);
  assert.ok(ALLOWED_THEMES.includes('xp'));
  assert.equal(createSettingsStore(tmp('omni-settings-xp-')).get().theme, 'xp', 'XP Classic is the default for new installs');
  const root = tmp('omni-settings-v11-');
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ theme: 'paper', minMusicDurationSec: 120, keepOriginal: false }));
  const s = createSettingsStore(root);
  assert.equal(s.get().theme, 'paper');
  assert.equal(s.get().minMusicDurationSec, 120);
  assert.equal(s.get().keepOriginal, false);
  s.update({ theme: 'not-a-theme', minMusicDurationSec: 1 });
  assert.equal(s.get().theme, 'paper', 'invalid theme is ignored and keeps the last valid choice');
  assert.equal(s.get().minMusicDurationSec, 10);
  s.update({ minMusicDurationSec: 9999 });
  assert.equal(s.get().minMusicDurationSec, 600);
  s.update({ theme: 'blueprint' });
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8')).theme, 'blueprint');
});

test('normalisation + artist tokens + title/artist/duration matching (owned vs suspected)', () => {
  assert.equal(normalizeText('  Night Breeze (Live)！！ '), normalizeText('night breeze live'));
  assert.deepEqual(normalizeArtistTokens('A / B feat. C & D'), ['a', 'b', 'c', 'd']);
  assert.ok(artistsOverlap('A / B', 'B'));
  assert.ok(!artistsOverlap('A', 'B'));
  const base = { path: 'C:\\lib\\x', fileName: 'x.flac', size: 10, album: '' };
  const tracks = [
    { ...base, key: 't1', format: 'flac', title: 'Night Breeze', artist: 'jinsang', durationMs: 126000 },
    { ...base, key: 't2', format: 'mp3', title: 'Night Breeze', artist: 'jinsang', durationMs: 126000 },
    { ...base, key: 't3', format: 'mp3', title: '夜曲', artist: '周杰伦 / 费玉清', durationMs: 226000 },
    { ...base, key: 't4', format: 'flac', title: '夜曲', artist: '周杰伦', durationMs: 300000 },
    { ...base, key: 't5', format: 'mp3', title: 'No Artist Song', artist: '', durationMs: 100000 },
    { ...base, key: 't6', format: 'flac', title: 'No Artist Song', artist: '真实歌手', durationMs: 100000 },
  ];
  const res = matchSongs([
    { id: 1, name: 'Night Breeze', artist: 'jinsang', durationMs: 127500 },
    { id: 2, name: 'night breeze', artist: 'jinsang', durationMs: 150000 },
    { id: 3, name: '夜曲', artist: '周杰伦', durationMs: 226800 },
    { id: 4, name: '不存在', artist: 'x', durationMs: 1000 },
    { id: 5, name: 'No Artist Song', artist: '真实歌手', durationMs: 100000 },
  ], tracks);
  assert.equal(res['1'].status, 'owned');
  assert.deepEqual(res['1'].formats, ['flac', 'mp3']);
  assert.equal(res['1'].ownedCount, 2);
  assert.ok(res['1'].matches.some((m) => m.format === 'ncm') === false);
  assert.equal(res['2'].status, 'suspected');
  assert.ok(res['2'].matches.every((m) => m.reason === '时长不一致'));
  assert.equal(res['3'].status, 'owned');
  assert.equal(res['3'].ownedCount, 1, 't3 (within 2%) is owned; t4 (long mismatch) is only suspected');
  assert.equal(res['3'].suspectedCount, 1);
  assert.equal(res['4'].status, null);
  assert.equal(res['5'].status, 'owned');
  assert.equal(res['5'].ownedCount, 1);
  assert.equal(res['5'].suspectedCount, 1);
});

test('music-like heuristic: durations, junk names, dash/tag rules, strict discovery rejects work files', () => {
  const meta = { format: 'mp3', durationMs: 120000, bitrate: 192000, title: '好音乐', artist: '歌手' };
  assert.equal(isMusicLike(meta, 'C:\\m\\好音乐.mp3', 60), true);
  assert.equal(isMusicLike(meta, 'C:\\m\\好音乐.mp3', 180), false, 'below configured minimum duration');
  assert.equal(isMusicLike({ ...meta, artist: '', durationMs: 120000 }, 'C:\\m\\歌手 - 好音乐.mp3', 60), true);
  assert.equal(isMusicLike({ ...meta, artist: '', durationMs: 120000, bitrate: 0 }, 'C:\\m\\随便音频.mp3', 60), false);
  assert.equal(isMusicLike({ ...meta, title: '通知音' }, 'C:\\m\\通知音.mp3', 60), false);
  assert.equal(isMusicLike({ ...meta, title: '会议录音' }, 'C:\\m\\会议录音-long.mp3', 60), false);
  assert.equal(isMusicLike(meta, 'C:\\m\\提示音\\好音乐.mp3', 60), false, 'junk parent folder');
  assert.equal(isMusicLike({ format: 'ncm', durationMs: 1000, title: '短歌', artist: '' }, 'C:\\m\\短歌.ncm', 60), true);
  assert.equal(isMusicLike({ ...meta, artist: '' }, 'C:\\m\\final_preview.mp3', 60), true, 'non-strict library scan keeps vague files');
  assert.equal(isMusicLike({ ...meta, artist: '' }, 'C:\\m\\final_preview.mp3', 60, { strict: true }), false);
  assert.equal(isMusicLike({ ...meta, artist: '', title: '歌' }, 'C:\\m\\love_A_k0_s20.wav', 60, { strict: true }), false);
  assert.equal(isMusicLike({ ...meta, artist: '' }, 'C:\\m\\我的歌.mp3', 60, { strict: true }), true);
});

test('rename plan: presets, Chinese tokens, sanitisation, conflicts and invalid templates', () => {
  const dir = tmp('omni-rp-');
  fs.writeFileSync(path.join(dir, '旧名-歌手.mp3'), 'x');
  const tracks = [
    { key: 'a', path: path.join(dir, 'a.mp3'), fileName: 'a.mp3', title: '夜曲', artist: '周杰伦', album: '十一月的萧邦' },
    { key: 'b', path: path.join(dir, 'b.mp3'), fileName: 'b.mp3', title: '夜曲', artist: '周杰伦', album: '十一月的萧邦' },
    { key: 'c', path: path.join(dir, 'c.flac'), fileName: 'c.flac', title: 'A/B? C', artist: 'X:Y', album: 'Z' },
    { key: 'd', path: path.join(dir, 'd.mp3'), fileName: 'd.mp3', title: '旧名', artist: '歌手', album: '' },
  ];
  let plan = computeRenamePlan(tracks.slice(0, 2), '{title}-{artist}');
  assert.equal(plan[0].newName, '夜曲-周杰伦.mp3');
  assert.equal(plan[0].status, 'rename');
  assert.equal(plan[1].newName, '夜曲-周杰伦 (1).mp3');
  assert.equal(plan[1].status, 'renamedConflict');
  plan = computeRenamePlan([tracks[2]], '{歌手}__{歌名}__{序号}');
  assert.equal(plan[0].newName, 'X_Y__A_B_ C__01.flac');
  plan = computeRenamePlan([tracks[3]], '{title}-{artist}');
  assert.equal(plan[0].status, 'renamedConflict');
  assert.equal(plan[0].newName, '旧名-歌手 (1).mp3');
  assert.ok(fs.existsSync(path.join(dir, '旧名-歌手.mp3')), 'existing file must not be overwritten in planning');
  plan = computeRenamePlan([tracks[2]], '{unknown}');
  assert.equal(plan[0].status, 'invalid');
  assert.equal(plan[0].newName, '');
  assert.equal(sanitizeFileName('  hi<>:"/\\|?* . '), 'hi_________');
  assert.equal(sanitizeFileName('. '), '');
  assert.equal(sanitizeFileName('CON'), '_CON');
});

test('duplicate grouping: exact hash groups, suspected same songs by title+artist, quality suggestion', () => {
  const t = (key, over) => ({ key, path: 'C:\\m\\' + key, fileName: key + '.flac', title: 'Song', artist: 'A', album: '', durationMs: 200000, size: 100, format: 'flac', bitrate: 800000, bitsPerSample: 16, sampleRate: 44100, ...over });
  const tracks = [
    t('a1', { format: 'mp3', bitrate: 320000, bitsPerSample: null, size: 10 }),
    t('a2', { format: 'mp3', bitrate: 320000, bitsPerSample: null, size: 10 }),
    t('b1', { title: 'Other', artist: 'B', format: 'mp3', bitrate: 320000 }),
    t('b2', { title: 'Other', artist: 'B', format: 'flac', bitrate: 900000 }),
    t('c1', { title: 'Tag A', artist: 'Z', format: 'mp3', size: 7 }),
    t('c2', { title: 'Tag B', artist: 'Z', format: 'mp3', size: 7 }),
  ];
  const hashes = new Map([['a1', 'hA'], ['a2', 'hA'], ['b1', 'hB1'], ['b2', 'hB2'], ['c1', 'hC'], ['c2', 'hC']]);
  const groups = buildDuplicateGroups(tracks, hashes);
  assert.equal(groups.length, 3);
  assert.equal(groups.filter((g) => g.kind === 'exact').length, 2);
  assert.equal(groups.filter((g) => g.kind === 'similar').length, 1);
  const same = groups.find((g) => g.kind === 'similar');
  assert.equal(same.tracks.length, 2);
  assert.equal(same.suggestedKeepKey, 'b2', 'FLAC should be suggested over MP3');
  const exact = groups.find((g) => g.title === 'Song');
  assert.equal(exact.kind, 'exact');
  assert.ok(exact.tracks.every((x) => x.sha256 === 'hA'));
  const untagged = groups.find((g) => g.title === 'Tag A');
  assert.equal(untagged.tracks.length, 2);
  assert.ok(untagged.note.includes('完全相同'));
  assert.equal(suggestKeep([tracks[0], tracks[3]]), 'b2'); // FLAC wins over MP3 despite key order
  assert.ok(qualityScore(tracks[3]) > qualityScore(tracks[0]));
  assert.deepEqual(formatSummary([{ format: 'mp3' }, { format: 'flac' }, { format: 'mp3' }]), ['flac', 'mp3']);
});

test('discovery: filtered folder scan (short/junk excluded), fixed-drive skip rules', async () => {
  const dir = tmp('omni-disc-'); const music = path.join(dir, 'My Music'); fs.mkdirSync(music);
  fs.copyFileSync(LONG, path.join(music, '音乐人A - 长音歌.flac'));
  fs.copyFileSync(SAMPLE, path.join(music, 'Annabel - Mistake.mp3'));
  fs.copyFileSync(NCM, path.join(music, '广东雨神 - 广东十年爱情故事.ncm'));
  const shortNeutral = path.join(music, '短歌.flac');
  fs.copyFileSync(SHORT, shortNeutral);
  require('../electron/ncm.cjs').writeAudioTags(shortNeutral, { title: '短歌', artist: '测试歌手' });
  fs.copyFileSync(JUNK, path.join(music, '会议录音.flac'));
  const r = await runDiscovery({ scope: 'paths', paths: [music], minDurationSec: 60 });
  assert.equal(r.stats.rootsScanned, 1);
  assert.equal(r.stats.folders, 1);
  assert.equal(r.stats.songs, 3);
  assert.equal(r.stats.candidates, 4, 'tiny 46 KB short file is excluded before metadata reading');
  assert.equal(r.stats.skippedJunk, 1);
  assert.equal(r.folders[0].path, path.resolve(music));
  assert.deepEqual(r.folders[0].songs.map((s) => s.format).sort(), ['flac', 'mp3', 'ncm']);
  assert.ok(r.folders[0].songs.every((s) => s.title && s.key && s.path));
  assert.equal(shouldSkipDir('node_modules', 'full'), true);
  assert.equal(shouldSkipDir('Windows', 'full'), true);
  assert.equal(shouldSkipDir('Windows', 'paths'), false);
  assert.equal(shouldSkipDir('stems', 'paths'), true);
  assert.equal(shouldSkipDir('_scratch', 'full'), true);
  assert.equal(shouldSkipDir('_scratch', 'paths'), false);
  await assert.rejects(() => runDiscovery({ scope: 'paths', paths: [], minDurationSec: 60 }), /请先选择/);
});

test('library service: root scan skips junk, persists, matches, organizes copy/move, renames, dedupes and trashes only via callback', async () => {
  const base = tmp('omni-lib-'); const libRoot = path.join(base, 'music'); fs.mkdirSync(libRoot);
  const uData = path.join(base, 'userdata'); fs.mkdirSync(uData);
  fs.copyFileSync(SAMPLE, path.join(libRoot, 'Annabel - Mistake.mp3'));
  fs.copyFileSync(SAMPLE, path.join(libRoot, 'Annabel - Mistake (副本).mp3'));
  fs.copyFileSync(LONG, path.join(libRoot, '测试音乐人 - 长音测试.flac'));
  fs.copyFileSync(NCM, path.join(libRoot, '广东雨神 - 广东十年爱情故事.ncm'));
  fs.copyFileSync(SHORT, path.join(libRoot, '提示音 - 短声.flac'));
  fs.copyFileSync(JUNK, path.join(libRoot, '会议录音.flac'));
  const updates = []; const scanProgress = []; const taskProgress = []; const trashed = [];
  const svc = createLibraryService({
    userData: uData, getSettings: () => ({ minMusicDurationSec: 60 }),
    trashItem: async (p) => { trashed.push(p); fs.unlinkSync(p); },
    onUpdate: (s) => updates.push(s),
    onProgress: (p) => { scanProgress.push(p); if (p.kind === 'task') taskProgress.push(p); },
  });
  svc.addSources({ roots: [libRoot], label: '单元测试' });
  await svc.rescan();
  let snap = svc.snapshot();
  assert.equal(snap.status, 'idle');
  assert.equal(snap.tracks.length, 4, 'short + junk excluded; 2 mp3 + flac + ncm included');
  assert.equal(snap.roots.length, 1);
  assert.ok(scanProgress.some((p) => p.kind === 'scan'));
  assert.ok(snap.tracks.every((t) => t.key && t.path && t.format && t.title && t.size > 0));
  // persisted and reloadable
  assert.ok(fs.existsSync(path.join(uData, 'local-library.json')));
  const svcReload = createLibraryService({ userData: uData, getSettings: () => ({ minMusicDurationSec: 60 }), trashItem: async () => {} });
  assert.equal(svcReload.snapshot().tracks.length, 4);
  assert.equal(svcReload.snapshot().roots[0].path, path.resolve(libRoot));
  const byName = (sub) => snap.tracks.find((t) => t.fileName.includes(sub));
  const sample1 = byName('Annabel - Mistake.mp3');
  const longTrack = byName('长音测试');
  const ncmTrack = byName('广东十年爱情故事');
  const matched = svc.match([{ id: 11, name: 'Mistake (测试)', artist: 'Annabel', durationMs: 278010 }, { id: 12, name: '长音测试', artist: '测试音乐人', durationMs: 70000 }]);
  assert.equal(matched['11'].status, 'owned');
  assert.deepEqual(matched['11'].formats, ['mp3']);
  assert.equal(matched['12'].status, 'owned');
  assert.deepEqual(matched['12'].formats, ['flac']);

  // Organise copy: artist folders, never overwrite; re-organising the same
  // source to the same target is now idempotent (no endless " (1)" copies).
  const org = path.join(base, 'organized');
  const r1 = await svc.organize({ mode: 'artist', action: 'copy', targetDir: org });
  assert.equal(r1.total, 4); assert.equal(r1.succeeded, 4); assert.equal(r1.failed, 0);
  assert.ok(fs.existsSync(path.join(org, 'Annabel', 'Annabel - Mistake.mp3')));
  assert.ok(fs.existsSync(path.join(org, '测试音乐人', '测试音乐人 - 长音测试.flac')));
  assert.ok(fs.existsSync(path.join(org, '广东雨神', '广东雨神 - 广东十年爱情故事.ncm')), 'original file name kept');
  assert.ok(fs.existsSync(longTrack.path), 'copy must keep source');
  const r2 = await svc.organize({ mode: 'artist', action: 'copy', targetDir: org, keys: [sample1.key] });
  assert.equal(r2.succeeded, 0); assert.equal(r2.skipped, 1);
  assert.ok(!fs.existsSync(path.join(org, 'Annabel', 'Annabel - Mistake (1).mp3')));
  assert.ok(fs.existsSync(path.join(org, 'Annabel', 'Annabel - Mistake.mp3')));
  assert.equal(fs.statSync(path.join(org, 'Annabel', 'Annabel - Mistake.mp3')).size, fs.statSync(sample1.path).size);
  assert.ok(taskProgress.some((p) => p.task === 'organize'));

  // Rename preview/apply with conflict resolution
  let preview = svc.renamePreview({ template: '{artist} - {title}' });
  assert.equal(preview.total, 4);
  assert.equal(preview.renameCount, 2, 'two source names already match the template');
  assert.equal(preview.unchangedCount, 2);
  assert.equal(preview.invalidCount, 0);
  assert.ok(preview.conflictCount >= 1, 'two identical Annabel titles in one dir need suffix');
  const ren = await svc.renameApply({ template: '{artist} - {title}' });
  assert.equal(ren.renamed, 2); assert.equal(ren.skipped, 2); assert.equal(ren.failed, 0);
  snap = svc.snapshot();
  assert.ok(snap.tracks.every((t) => t.fileName.startsWith(t.artist + ' - ')));
  assert.ok(snap.tracks.some((t) => t.fileName === 'Annabel - Mistake (测试).mp3'));
  assert.ok(snap.tracks.some((t) => t.fileName === 'Annabel - Mistake (测试) (1).mp3'));
  assert.ok(!fs.existsSync(sample1.path));
  assert.ok(fs.existsSync(path.join(libRoot, 'Annabel - Mistake (测试).mp3')));

  // Duplicates: exact same content; human-chosen copy is passed to trash callback only
  const dup = await svc.findDuplicates();
  assert.equal(dup.groups.length, 1);
  assert.equal(dup.groups[0].kind, 'exact');
  assert.equal(dup.groups[0].tracks.length, 2);
  assert.equal(dup.removableCount, 1);
  const keepKey = dup.groups[0].suggestedKeepKey;
  const keepTrack = dup.groups[0].tracks.find((t) => t.key === keepKey);
  const removeTrack = dup.groups[0].tracks.find((t) => t.key !== keepKey);
  const tr = await svc.trashFiles([removeTrack.path, path.join(base, 'not-in-library.txt')]);
  assert.equal(tr.trashed.length, 1);
  assert.equal(tr.failed.length, 1);
  assert.deepEqual(trashed, [removeTrack.path]);
  assert.equal(fs.existsSync(removeTrack.path), false);
  assert.equal(fs.existsSync(keepTrack.path), true);
  assert.equal(svc.snapshot().tracks.length, 3);
  assert.equal((await svc.findDuplicates()).groups.length, 0);

  // Move one remaining file to an archive target: source disappears, target added as root when requested
  const longNow = svc.snapshot().tracks.find((t) => t.format === 'flac');
  const movedTarget = path.join(base, 'moved');
  const mv = await svc.organize({ mode: 'album', action: 'move', targetDir: movedTarget, keys: [longNow.key], addTargetToLibrary: true });
  assert.equal(mv.succeeded, 1); assert.equal(mv.failed, 0);
  assert.equal(fs.existsSync(longNow.path), false);
  assert.ok(fs.existsSync(path.join(movedTarget, '测试专辑', longNow.fileName)));
  snap = svc.snapshot();
  assert.equal(snap.tracks.length, 3, 'moved file is re-indexed under the new added root');
  assert.ok(snap.roots.some((r) => r.path === path.resolve(movedTarget) && r.label === '整理归档'));

  // clearSources removes index but never disk files
  svc.clearSources(); await svc.rescan();
  assert.equal(svc.snapshot().tracks.length, 0);
  assert.ok(fs.existsSync(keepTrack.path) || fs.existsSync(path.join(libRoot, keepTrack.fileName)));
});

(async () => {
  let failed = 0; const started = Date.now();
  for (const t of tests) {
    const s = Date.now();
    try { await t.fn(); console.log(`  ✓ ${t.name} (${Date.now() - s} ms)`); }
    catch (err) { failed += 1; console.error(`  ✗ ${t.name}`); console.error(err && err.stack ? err.stack : err); }
  }
  for (const dir of tempDirs) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
  console.log(`\n${tests.length - failed}/${tests.length} v1.1 library tests passed in ${((Date.now() - started) / 1000).toFixed(1)}s${failed ? ' — FAILED' : ''}`);
  process.exit(failed ? 1 : 0);
})();
