'use strict';

/**
 * NCM container reader, streaming decoder and audio tag writer.
 *
 * The NCM format is a thin encrypted wrapper around an ordinary FLAC or MP3
 * stream. Decryption here only restores the original bytes: no audio codec or
 * sample rate is changed. The container layout and cipher closely follow the
 * open-source ncmdump project (taurusxin/ncmdump, MIT).
 */

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const CORE_KEY = Buffer.from([
  0x68, 0x7a, 0x48, 0x52, 0x41, 0x6d, 0x73, 0x6f,
  0x35, 0x6b, 0x49, 0x6e, 0x62, 0x61, 0x78, 0x57,
]);
const MODIFY_KEY = Buffer.from([
  0x23, 0x31, 0x34, 0x6c, 0x6a, 0x6b, 0x5f, 0x21,
  0x5c, 0x5d, 0x26, 0x30, 0x55, 0x3c, 0x27, 0x28,
]);
const MAGIC = 'CTENFDAM';

class NcmError extends Error {
  constructor(message, code = 'NCM_ERROR') {
    super(message);
    this.name = 'NcmError';
    this.code = code;
  }
}

function readAt(fd, position, length) {
  const buf = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    let n;
    try {
      n = fs.readSync(fd, buf, done, length - done, position + done);
    } catch (err) {
      throw new NcmError(`无法读取 NCM 文件：${err.message}`, 'READ_FAILED');
    }
    if (n <= 0) throw new NcmError('NCM 文件不完整或已损坏（数据被截断）', 'TRUNCATED');
    done += n;
  }
  return buf;
}

function readU32(fd, position) {
  return readAt(fd, position, 4).readUInt32LE(0);
}

function aesEcbDecrypt(data, key) {
  try {
    const decipher = crypto.createDecipheriv('aes-128-ecb', key, null);
    decipher.setAutoPadding(true);
    return Buffer.concat([decipher.update(data), decipher.final()]);
  } catch {
    throw new NcmError('NCM 密钥数据无效，无法解开此文件', 'BAD_KEY');
  }
}

function makeMask(key) {
  const box = Buffer.alloc(256);
  for (let i = 0; i < 256; i += 1) box[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i += 1) {
    j = (j + box[i] + key[i % key.length]) & 0xff;
    const tmp = box[i];
    box[i] = box[j];
    box[j] = tmp;
  }
  const mask = Buffer.alloc(256);
  for (let i = 0; i < 256; i += 1) {
    const index = (i + 1) & 0xff;
    const a = box[index];
    mask[i] = box[(a + box[(a + index) & 0xff]) & 0xff];
  }
  return mask;
}

function decodeNcmMetadata(encrypted) {
  const buf = Buffer.from(encrypted);
  for (let i = 0; i < buf.length; i += 1) buf[i] ^= 0x63;
  if (buf.length <= 22) throw new Error('metadata too short');
  const base64 = buf.subarray(22).toString('latin1');
  const cipher = Buffer.from(base64, 'base64');
  const plain = aesEcbDecrypt(cipher, MODIFY_KEY).toString('utf8');
  if (!plain.startsWith('music:')) throw new Error('unexpected metadata prefix');
  return JSON.parse(plain.slice(6));
}

function sniffImageMime(buf) {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (buf.length >= 3 && buf.subarray(0, 3).toString('latin1') === 'GIF') return 'image/gif';
  return 'image/jpeg';
}

function artistFromMetadata(raw) {
  if (!raw || !Array.isArray(raw.artist)) return '';
  const names = [];
  for (const entry of raw.artist) {
    if (Array.isArray(entry) && entry.length && typeof entry[0] === 'string' && entry[0].trim()) names.push(entry[0].trim());
    else if (typeof entry === 'string' && entry.trim()) names.push(entry.trim());
  }
  return names.join(' / ');
}

function cleanText(value, fallback = '') {
  if (value === null || value === undefined) return fallback;
  return String(value).replace(/\0/g, '').trim();
}

function normalizeMetadata(raw, sourcePath) {
  const base = path.basename(sourcePath).replace(/\.ncm$/i, '');
  let title = '';
  let artist = '';
  let album = '';
  let durationMs = 0;
  let bitrate = 0;
  let metaFormat = '';
  let pictureUrl = '';
  if (raw && typeof raw === 'object') {
    title = cleanText(raw.musicName);
    artist = artistFromMetadata(raw);
    album = cleanText(raw.album);
    durationMs = Number(raw.duration) > 0 ? Math.round(Number(raw.duration)) : 0;
    bitrate = Number(raw.bitrate) > 0 ? Math.round(Number(raw.bitrate)) : 0;
    metaFormat = cleanText(raw.format).toLowerCase();
    pictureUrl = cleanText(raw.pic);
  }
  if (!title && base) {
    const idx = base.indexOf(' - ');
    if (idx > 0) {
      if (!artist) artist = base.slice(0, idx).trim();
      title = base.slice(idx + 3).trim();
    } else {
      title = base.trim() || '未知歌曲';
    }
  }
  return { title, artist, album, durationMs, bitrate, metaFormat, pictureUrl };
}

/**
 * Parse only the header of an NCM file. Returns a public metadata view plus
 * private cipher material (`mask`, offsets) used by decryptAudio().
 */
function parseNcmHeader(filePath, options = {}) {
  const wantCover = options.withCover !== false;
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
  } catch (err) {
    throw new NcmError(`无法打开文件：${err.message}`, 'OPEN_FAILED');
  }
  try {
    const st = fs.fstatSync(fd);
    const size = st.size;
    if (size < 64) throw new NcmError('文件太小，不是有效的 NCM 文件', 'NOT_NCM');
    const magic = readAt(fd, 0, 8).toString('latin1');
    if (magic !== MAGIC) throw new NcmError('不是有效的网易云 NCM 文件（文件头不匹配）', 'NOT_NCM');

    let pos = 10;
    const keyLen = readU32(fd, pos);
    pos += 4;
    if (keyLen < 16 || keyLen > 1024 * 1024 || pos + keyLen + 16 > size) {
      throw new NcmError('NCM 密钥区损坏，无法定位音频', 'BAD_HEADER');
    }
    const keyData = readAt(fd, pos, keyLen);
    pos += keyLen;
    for (let i = 0; i < keyData.length; i += 1) keyData[i] ^= 0x64;
    const keyPlain = aesEcbDecrypt(keyData, CORE_KEY);
    if (keyPlain.length <= 17 || keyPlain.subarray(0, 17).toString('latin1') !== 'neteasecloudmusic') {
      throw new NcmError('NCM 密钥数据无效，无法解开此文件', 'BAD_KEY');
    }
    const streamKey = keyPlain.subarray(17);
    const mask = makeMask(streamKey);

    const metaLen = readU32(fd, pos);
    pos += 4;
    if (metaLen > 32 * 1024 * 1024) throw new NcmError('NCM 元数据区异常', 'BAD_HEADER');
    let rawMeta = null;
    const warnings = [];
    if (metaLen > 0) {
      if (pos + metaLen + 8 > size) throw new NcmError('NCM 元数据区不完整', 'TRUNCATED');
      try {
        rawMeta = decodeNcmMetadata(readAt(fd, pos, metaLen));
      } catch (err) {
        // A missing metadata block does not prevent us from decrypting audio.
        warnings.push('歌曲信息标签解析失败，已回退到文件名');
      }
      pos += metaLen;
    }
    pos += 5;
    if (pos + 8 > size) throw new NcmError('NCM 数据已损坏（缺少封面信息）', 'TRUNCATED');
    const frameLen = readU32(fd, pos);
    pos += 4;
    const coverLen = readU32(fd, pos);
    pos += 4;
    if (coverLen > frameLen || pos + frameLen > size) throw new NcmError('NCM 封面区损坏，无法定位音频', 'BAD_HEADER');
    let cover = null;
    if (wantCover && coverLen > 0 && coverLen < 32 * 1024 * 1024) {
      const data = readAt(fd, pos, coverLen);
      const mime = sniffImageMime(data);
      cover = { data, mime, ext: mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg' };
    }
    pos += frameLen;

    const audioStart = pos;
    const audioSize = size - audioStart;
    if (audioSize < 16) throw new NcmError('NCM 中未找到音频数据', 'NO_AUDIO');
    const header = Buffer.from(readAt(fd, audioStart, 16));
    for (let i = 0; i < header.length; i += 1) header[i] ^= mask[i & 0xff];
    let format = 'unknown';
    if (header.subarray(0, 4).toString('latin1') === 'fLaC') format = 'flac';
    else if (header.subarray(0, 3).toString('latin1') === 'ID3' || (header[0] === 0xff && (header[1] & 0xe0) === 0xe0)) format = 'mp3';
    if (format === 'unknown') {
      throw new NcmError('NCM 内含的音频格式不受支持（仅支持 FLAC / MP3）', 'UNSUPPORTED_FORMAT');
    }

    const info = normalizeMetadata(rawMeta, filePath);
    return {
      sourcePath: filePath,
      fileName: path.basename(filePath),
      fileSize: size,
      mtimeMs: st.mtimeMs,
      ...info,
      format,
      cover,
      warnings,
      audioStart,
      audioSize,
      mask,
    };
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
  }
}

function publicHeader(parsed) {
  return {
    sourcePath: parsed.sourcePath,
    fileName: parsed.fileName,
    fileSize: parsed.fileSize,
    mtimeMs: parsed.mtimeMs,
    title: parsed.title,
    artist: parsed.artist,
    album: parsed.album,
    durationMs: parsed.durationMs,
    bitrate: parsed.bitrate,
    format: parsed.format,
    warnings: parsed.warnings,
  };
}

function isAbortError(err) {
  return Boolean(err && (err.name === 'AbortError' || err.code === 'ABORT_ERR'));
}

/**
 * XOR-decrypt the audio range into `tempPath`. Progress is reported per chunk.
 */
async function decryptAudio(parsed, tempPath, { signal, onProgress } = {}) {
  const { sourcePath, audioStart, audioSize, mask } = parsed;
  let offset = 0;
  const readStream = fs.createReadStream(sourcePath, {
    start: audioStart,
    end: audioStart + audioSize - 1,
    highWaterMark: 512 * 1024,
  });
  const xor = new Transform({
    transform(chunk, _enc, cb) {
      try {
        for (let i = 0; i < chunk.length; i += 1) {
          chunk[i] ^= mask[offset & 0xff];
          offset += 1;
        }
        if (onProgress) onProgress(Math.min(1, offset / audioSize));
        cb(null, chunk);
      } catch (err) {
        cb(err);
      }
    },
  });
  const writeStream = fs.createWriteStream(tempPath, { flags: 'wx' });
  await pipeline(readStream, xor, writeStream, { signal });
  if (offset !== audioSize) throw new NcmError('音频解密数据长度异常', 'DECRYPT_LENGTH');
  return { bytes: offset };
}

function getTaglib() {
  // Loaded lazily: only conversion and tag editing need it.
  return require('node-taglib-sharp');
}

function splitPerformers(artist) {
  const text = cleanText(artist);
  if (!text) return [];
  return [text];
}

/**
 * Write title / artist / album / cover / lyrics and extended metadata into
 * a plain FLAC or MP3 file. Extended fields: subtitle, date, genre, language.
 * `fields` uses undefined to mean "leave unchanged", empty string to clear.
 */
function writeAudioTags(filePath, fields) {
    const lib = getTaglib();
    const { File, Picture, PictureType, ByteVector } = lib;
  let file;
  try {
    file = File.createFromPath(filePath);
    const tag = file.tag;
    if (!tag) throw new Error('音频文件没有可写入的标签');
    if (fields.title !== undefined) tag.title = cleanText(fields.title);
    if (fields.artist !== undefined) tag.performers = splitPerformers(fields.artist);
    if (fields.album !== undefined) tag.album = cleanText(fields.album);
    if (fields.genres !== undefined) tag.genres = Array.isArray(fields.genres) ? fields.genres : [];
    if (fields.genre !== undefined) tag.genres = cleanText(fields.genre) ? [cleanText(fields.genre)] : [];
    if (fields.subtitle !== undefined) tag.subtitle = cleanText(fields.subtitle);

    const isFlac = file.constructor.name === 'FlacFile';
    if (fields.lyrics !== undefined) {
      if (isFlac) {
        const xiph = tag.xiphComment;
        if (xiph) xiph.lyrics = fields.lyrics;
      } else {
        tag.lyrics = fields.lyrics;
      }
    }
    if (fields.language !== undefined) {
      const lang = cleanText(fields.language).slice(0, 80);
      if (isFlac) {
        const xiph = tag.xiphComment;
        if (xiph) {
          if (lang) xiph.setFieldAsStrings('LANGUAGE', lang);
          else xiph.removeField('LANGUAGE');
        }
      } else {
        const id3 = file.getTag(lib.TagTypes.Id3v2, true);
        if (id3) {
          id3.removeFrames(lib.Id3v2FrameIdentifiers.TLAN);
          if (lang) {
            const lf = lib.Id3v2TextInformationFrame.fromIdentifier(lib.Id3v2FrameIdentifiers.TLAN);
            lf.text = [lang];
            id3.addFrame(lf);
          }
        }
      }
    }
    if (fields.date !== undefined) {
      const date = cleanText(fields.date).slice(0, 40);
      if (isFlac) {
        const xiph = tag.xiphComment;
        if (xiph) {
          if (date) xiph.setFieldAsStrings('DATE', date);
          else xiph.removeField('DATE');
        }
      } else {
        const id3 = file.getTag(lib.TagTypes.Id3v2, true);
        if (id3) {
          id3.version = 4;
          id3.removeFrames(lib.Id3v2FrameIdentifiers.TDRC);
          id3.removeFrames(lib.Id3v2FrameIdentifiers.TYER);
          if (lib.Id3v2FrameIdentifiers.TDAT) id3.removeFrames(lib.Id3v2FrameIdentifiers.TDAT);
          if (date) {
            const df = lib.Id3v2TextInformationFrame.fromIdentifier(lib.Id3v2FrameIdentifiers.TDRC);
            df.text = [date];
            id3.addFrame(df);
          }
        }
      }
    }
    if (fields.cover) {
      const bytes = ByteVector.fromByteArray(fields.cover.data);
      const picture = Picture.fromFullData(
        bytes,
        PictureType.FrontCover,
        fields.cover.mime || 'image/jpeg',
        'Front Cover',
      );
      tag.pictures = [picture];
    } else if (fields.removeCover) {
      tag.pictures = [];
    }
    file.save();
  } finally {
    if (file) {
      try { file.dispose(); } catch { /* ignore */ }
    }
  }
}

function readAudioInfo(filePath) {
  const { File } = getTaglib();
  let file;
  try {
    file = File.createFromPath(filePath);
    const p = file.properties || {};
    const codec = (p.codecs && p.codecs[0]) || (p._codecs && p._codecs[0]) || {};
    const durationMs = Math.round(p.durationMilliseconds || p._duration || 0);
    const sampleRate = codec.sampleRate || codec._audioSampleRate || codec._sampleRate || 0;
    const channelMode = codec._channelMode;
    const channels = codec.audioChannels || codec._audioChannels || (channelMode !== undefined ? (channelMode === 3 ? 1 : 2) : 0);
    const bitsPerSample = codec.bitsPerSample || codec._bitsPerSample || null;
    const bitrateKbps = codec._bitrate ? Math.round(codec._bitrate) : null;
    let fileSize = 0;
    try { fileSize = fs.statSync(filePath).size; } catch { /* ignore */ }
    const computedBitrate = durationMs > 0 ? Math.round((fileSize * 8000) / durationMs) : null;
    return {
      durationMs,
      sampleRate,
      channels,
      bitsPerSample,
      bitrate: bitrateKbps ? bitrateKbps * 1000 : computedBitrate,
      fileSize,
      container: file.constructor.name === 'FlacFile' ? 'flac' : 'mp3',
    };
  } catch {
    return null;
  } finally {
    if (file) {
      try { file.dispose(); } catch { /* ignore */ }
    }
  }
}

/** Read a text file that may be UTF-8 / UTF-16 (with BOM) or GB18030. */
function readTextAuto(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8');
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buf.subarray(2));
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buf.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try { return new TextDecoder('gb18030').decode(buf); } catch { return buf.toString('utf8'); }
  }
}

/** Sibling .lrc next to the source NCM (same base name). */
function findLyricPath(sourcePath) {
  const base = sourcePath.replace(/\.ncm$/i, '');
  const direct = `${base}.lrc`;
  try {
    if (fs.existsSync(direct) && fs.statSync(direct).isFile()) return direct;
  } catch { /* ignore */ }
  try {
    const dir = path.dirname(sourcePath);
    const wanted = `${path.basename(base).toLowerCase()}.lrc`;
    for (const name of fs.readdirSync(dir)) {
      if (name.toLowerCase() === wanted) return path.join(dir, name);
    }
  } catch { /* ignore */ }
  return null;
}

module.exports = {
  NcmError,
  isAbortError,
  parseNcmHeader,
  publicHeader,
  decryptAudio,
  writeAudioTags,
  readAudioInfo,
  readTextAuto,
  findLyricPath,
};
