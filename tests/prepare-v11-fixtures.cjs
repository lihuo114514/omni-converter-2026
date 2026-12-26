'use strict';
// Rebuilds the temporary v1.1 E2E fixture folders. They live under tests/fixtures (never packaged).
const fs = require('node:fs'); const path = require('node:path');
const FIX = path.join(__dirname, 'fixtures'); const src = path.join(FIX, 'e2e-src'); const outSrc = path.join(FIX, 'v11-src'); const extra = path.join(FIX, 'v11-extra'); const org = path.join(FIX, 'v11-organized');
for (const dir of [outSrc, extra, org]) { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); }
fs.cpSync(src, outSrc, { recursive: true });
const ncmName = '市川淳 - ヨスガノソラ メインテーマ -願い-.ncm';
fs.copyFileSync(path.join(src, ncmName), path.join(extra, '新加入 - 测试曲.ncm'));
fs.copyFileSync(path.join(FIX, 'sample.mp3'), path.join(extra, 'sample.mp3'));
fs.copyFileSync(path.join(FIX, 'audio-mistake-similar.flac'), path.join(extra, 'sample-same.flac'));
fs.copyFileSync(path.join(FIX, 'audio-long-tone.flac'), path.join(extra, '测试音乐人 - 长音测试.flac'));
fs.copyFileSync(path.join(FIX, 'audio-short-notice.flac'), path.join(extra, '提示音 - 短音频.flac'));
fs.copyFileSync(path.join(FIX, 'audio-junk-recording.flac'), path.join(extra, '会议录音.flac'));
console.log('prepared v11 fixtures: src=' + outSrc + ', extra=' + extra);
