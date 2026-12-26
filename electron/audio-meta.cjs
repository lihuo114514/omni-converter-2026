'use strict';

/**
 * Metadata reader shared by the local library, music folder discovery and
 * duplicate detection. NCM containers are read directly; ordinary audio files
 * go through node-taglib-sharp. Only headers/tags are read (never the whole
 * audio stream), so indexing a folder stays fast.
 */

const fs = require('node:fs');
const path = require('node:path');
const { parseNcmHeader } = require('./ncm.cjs');

const AUDIO_EXTENSIONS = [
  '.ncm', '.flac', '.mp3', '.m4a', '.aac', '.wav', '.ogg', '.opus',
  '.ape', '.wma', '.aiff', '.aif',
];
const AUDIO_EXT_SET = new Set(AUDIO_EXTENSIONS);

function normalizedExt(fileNameOrPath) {
  const ext = path.extname(String(fileNameOrPath || '')).toLowerCase();
  if (ext === '.aif') return '.aiff';
  return ext;
}

/** Detect the real container even when a downloader left a wrong/double extension. */
function sniffAudioContainer(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(16);
    const n = fs.readSync(fd, buf, 0, 16, 0);
    if (n >= 8 && buf.toString('latin1', 4, 8) === 'ftyp') return { format: 'm4a', mime: 'audio/mp4' };
    if (n >= 4) {
      const magic = buf.toString('latin1', 0, 4);
      if (magic === 'fLaC') return { format: 'flac', mime: 'audio/x-flac' };
      if (magic === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) return { format: 'mp3', mime: 'audio/mpeg' };
    }
  } catch { /* fall back to extension-based TagLib detection */ } finally {
    try { if (fd !== undefined) fs.closeSync(fd); } catch { /* ignore */ }
  }
  return null;
}

function isSupportedAudio(fileNameOrPath) {
  return AUDIO_EXT_SET.has(normalizedExt(fileNameOrPath));
}

function formatFromExt(ext) {
  const e = String(ext || '').replace(/^\./, '').toLowerCase();
  if (e === 'aif') return 'aiff';
  if (e === 'ncm') return 'ncm';
  return e || 'unknown';
}

function clean(value) {
  return String(value === null || value === undefined ? '' : value).replace(/\0/g, '').trim();
}

function fallbackFromFileName(fileName) {
  let stem = String(fileName || '').replace(/\.[^.]+$/, '').trim();
  stem = stem.replace(/^\d{1,3}[.\-_\s]+(?=\D)/, '').trim() || stem;
  // Some downloaders leave a doubled extension (Song.mp3.mp3). Strip the
  // additional audio extension so the fallback title is just "Song".
  const extraExt = /\.(?:ncm|flac|mp3|m4a|m4b|aac|wav|ogg|opus|ape|wma|aiff|aif)$/i;
  for (let i = 0; i < 2 && extraExt.test(stem); i += 1) stem = stem.replace(extraExt, '').trim() || stem;
  const spacedPlaceholder = /^(.+?)\s+[-–—]\s+(?:未知歌手|未知艺术家|未知艺人|unknown\s+artist)$/i.exec(stem);
  if (spacedPlaceholder) return { artist: '', title: spacedPlaceholder[1].trim() || stem };
  const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(stem);
  if (m) {
    let artist = m[1].trim();
    if (/^(?:未知歌手|未知艺术家|未知艺人|unknown(?:\s+artist)?|various\s+artists)$/i.test(artist)) artist = '';
    return { artist, title: m[2].trim() || stem };
  }
  // Files from some downloaders are literally named "Title-未知歌手.flac".
  // That suffix is a placeholder, not part of the song title.
  const placeholderSuffix = /\s*[-–—_]?\s*(?:未知歌手|未知艺术家|未知艺人|unknown\s+artist)\s*$/i;
  if (placeholderSuffix.test(stem)) stem = stem.replace(placeholderSuffix, '').trim() || stem;
  return { artist: '', title: stem || '未知歌曲' };
}

function readPlainAudioMeta(filePath) {
  const { File } = require('node-taglib-sharp');
  let file;
  try {
    const ext = normalizedExt(filePath);
    const extFormat = formatFromExt(ext);
    const sniffed = sniffAudioContainer(filePath);
    const mismatched = sniffed && sniffed.format !== extFormat;
    // A file named .mp3 can really be an M4A/MP4 stream. Tell TagLib the
    // sniffed MIME type so its properties (duration/bitrate/tags) are read.
    file = mismatched ? File.createFromPath(filePath, sniffed.mime) : File.createFromPath(filePath);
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
    const computedBitrate = durationMs > 0 && fileSize > 0 ? Math.round((fileSize * 8000) / durationMs) : null;
    let title = '';
    let artist = '';
    let album = '';
    let subtitle = '';
    let releaseDate = '';
    let genre = '';
    let language = '';
    try {
      const tag = file.tag;
      if (tag) {
        title = clean(tag.title);
        album = clean(tag.album);
        subtitle = clean(tag.subtitle || '');
        try {
          const gs = tag.genres;
          genre = Array.isArray(gs) ? clean(gs[0] || '') : clean(gs || '');
        } catch { /* ignore */ }
        const performers = tag.performers;
        if (Array.isArray(performers)) artist = performers.map(clean).filter(Boolean).join(' / ');
        else if (typeof performers === 'string') artist = clean(performers);
        if (!artist) {
          try { artist = clean(tag.firstPerformer || ''); } catch { /* ignore */ }
        }
        const isFlac = file.constructor.name === 'FlacFile';
        if (isFlac) {
          try {
            const xiph = tag.xiphComment;
            if (xiph) {
              releaseDate = clean(xiph.getFieldFirstValue('DATE') || '');
              language = clean(xiph.getFieldFirstValue('LANGUAGE') || '');
            }
          } catch { /* ignore */ }
        } else {
          try {
            const { TagTypes, Id3v2FrameIdentifiers } = require('node-taglib-sharp');
            const id3 = file.getTag(TagTypes.Id3v2, false);
            if (id3) {
              const readText = (ident) => {
                const fr = id3.frames.find((x) => x.frameId === ident);
                return fr && Array.isArray(fr.text) ? clean(fr.text.join('')) : '';
              };
              if (Id3v2FrameIdentifiers.TDRC) releaseDate = readText(Id3v2FrameIdentifiers.TDRC);
              const year = readText(Id3v2FrameIdentifiers.TYER);
              const day = Id3v2FrameIdentifiers.TDAT ? readText(Id3v2FrameIdentifiers.TDAT) : '';
              if (!releaseDate && year) releaseDate = day ? `${year}-${day.slice(0, 2)}-${day.slice(2, 4)}` : year;
              language = readText(Id3v2FrameIdentifiers.TLAN);
            }
          } catch { /* ignore */ }
        }
        if (!releaseDate) {
          try { if (tag.year) releaseDate = String(tag.year); } catch { /* ignore */ }
        }
      }
    } catch { /* tags may be absent or malformed; keep the container properties */ }
    return {
      format: mismatched ? sniffed.format : extFormat,
      title,
      artist,
      album,
      subtitle,
      releaseDate,
      genre,
      language,
      durationMs,
      sampleRate,
      channels,
      bitsPerSample: bitsPerSample || null,
      bitrate: bitrateKbps ? bitrateKbps * 1000 : computedBitrate,
    };
  } finally {
    if (file) {
      try { file.dispose(); } catch { /* ignore */ }
    }
  }
}

/**
 * Read metadata from an NCM container or an ordinary audio file.
 * For .ncm `format` is "ncm" (what the user sees on disk) and `innerFormat`
 * says whether the contained stream is flac or mp3.
 */
function readAudioMeta(filePath) {
  const ext = normalizedExt(filePath);
  if (ext === '.ncm') {
    const h = parseNcmHeader(filePath, { withCover: false });
    const missingFields = [];
    if (!h.title) missingFields.push('title');
    if (!h.artist) missingFields.push('artist');
    if (!h.album) missingFields.push('album');
    return {
      format: 'ncm',
      innerFormat: h.format,
      title: h.title || '',
      artist: h.artist || '',
      album: h.album || '',
      subtitle: '', releaseDate: '', genre: '', language: '',
      missingFields,
      durationMs: h.durationMs || 0,
      sampleRate: 0,
      channels: 0,
      bitsPerSample: null,
      bitrate: h.bitrate || null,
    };
  }
  const meta = readPlainAudioMeta(filePath);
  const fb = fallbackFromFileName(path.basename(filePath));
  const missingFields = [];
  if (!meta.title) missingFields.push('title');
  if (!meta.artist) missingFields.push('artist');
  if (!meta.album) missingFields.push('album');
  if (!meta.title) meta.title = fb.title || path.basename(filePath);
  if (!meta.artist) meta.artist = '';
  meta.missingFields = missingFields;
  return meta;
}

/** Read embedded lyrics text (FLAC Vorbis LYRICS / MP3 USLT). Empty when absent/unsupported. */
function readEmbeddedLyrics(filePath) {
  const { File } = require('node-taglib-sharp');
  let file;
  try {
    file = File.createFromPath(filePath);
    let text = '';
    try {
      if (file.constructor.name === 'FlacFile' && file.tag && file.tag.xiphComment) {
        text = file.tag.xiphComment.getFieldFirstValue('LYRICS') || file.tag.xiphComment.getFieldFirstValue('UNSYNCEDLYRICS') || '';
      }
    } catch { /* ignore */ }
    if (!text) { try { text = file.tag && file.tag.lyrics ? String(file.tag.lyrics) : ''; } catch { /* ignore */ } }
    return String(text || '').replace(/\0/g, '').trim();
  } catch { return ''; } finally {
    if (file) { try { file.dispose(); } catch { /* ignore */ } }
  }
}

module.exports = {
  AUDIO_EXTENSIONS,
  isSupportedAudio,
  normalizedExt,
  formatFromExt,
  sniffAudioContainer,
  fallbackFromFileName,
  readAudioMeta,
  readEmbeddedLyrics,
};
