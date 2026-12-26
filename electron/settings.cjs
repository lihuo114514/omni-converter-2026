'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ALLOWED_QUALITIES = ['standard', 'higher', 'exhigh', 'lossless', 'hires'];
const ALLOWED_CONFLICT = ['rename', 'skip', 'overwrite'];
const ALLOWED_LYRICS = ['copy', 'embed', 'both', 'off'];
const ALLOWED_OUTPUT_MODE = ['source', 'custom'];
const ALLOWED_THEMES = ['xp', 'light-glass', 'dark-glass', 'paper', 'blueprint', 'warm-matte'];

function createSettingsStore(userData, defaults = {}) {
  const file = path.join(userData, 'settings.json');
  const baseDefaults = {
    outputDirMode: 'source',
    customOutputDir: '',
    // v1.2: NCM is only a transport container; after a successful conversion
    // the source is moved to the recycle bin by default.
    keepOriginal: false,
    ncmPolicyVersion: 2,
    conflictPolicy: 'rename',
    lyricsMode: 'copy',
    concurrency: 3,
    downloadDir: '',
    quality: 'lossless',
    downloadDecode: true,
    downloadConcurrency: 2,
    animatedBackground: true,
  theme: 'xp',
    minMusicDurationSec: 60,
    ...defaults,
  };
  let data = { ...baseDefaults };
  let migrateNcmPolicy = false;
  try {
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw && typeof raw === 'object') {
        data = { ...baseDefaults, ...raw };
        // Existing 1.0/1.1 settings were created when "keep original NCM"
        // defaulted to true. The user's new policy is to remove the encrypted
        // source after a successful conversion, so apply it once.
        if (Number(raw.ncmPolicyVersion) !== 2) {
          data.keepOriginal = false;
          data.ncmPolicyVersion = 2;
          migrateNcmPolicy = true;
        }
      }
    }
  } catch {
    data = { ...baseDefaults };
  }
  data = sanitize(data, data);
  if (migrateNcmPolicy) {
    try { persist(); } catch { /* ignore */ }
  }

  function sanitize(patch, current) {
    const next = { ...current };
    if (!patch || typeof patch !== 'object') return next;
    if (ALLOWED_OUTPUT_MODE.includes(patch.outputDirMode)) next.outputDirMode = patch.outputDirMode;
    if (typeof patch.customOutputDir === 'string') next.customOutputDir = patch.customOutputDir.slice(0, 1000);
    if (typeof patch.keepOriginal === 'boolean') next.keepOriginal = patch.keepOriginal;
    if (ALLOWED_CONFLICT.includes(patch.conflictPolicy)) next.conflictPolicy = patch.conflictPolicy;
    if (ALLOWED_LYRICS.includes(patch.lyricsMode)) next.lyricsMode = patch.lyricsMode;
    if (patch.concurrency !== undefined) {
      const n = Math.round(Number(patch.concurrency));
      if (Number.isFinite(n)) next.concurrency = Math.max(1, Math.min(8, n));
    }
    if (typeof patch.downloadDir === 'string') next.downloadDir = patch.downloadDir.slice(0, 1000);
    if (ALLOWED_QUALITIES.includes(patch.quality)) next.quality = patch.quality;
    if (typeof patch.downloadDecode === 'boolean') next.downloadDecode = patch.downloadDecode;
    if (patch.downloadConcurrency !== undefined) {
      const n = Math.round(Number(patch.downloadConcurrency));
      if (Number.isFinite(n)) next.downloadConcurrency = Math.max(1, Math.min(4, n));
    }
    if (typeof patch.animatedBackground === 'boolean') next.animatedBackground = patch.animatedBackground;
    if (ALLOWED_THEMES.includes(patch.theme)) next.theme = patch.theme;
    if (patch.minMusicDurationSec !== undefined) {
      const n = Math.round(Number(patch.minMusicDurationSec));
      if (Number.isFinite(n)) next.minMusicDurationSec = Math.max(10, Math.min(600, n));
    }
    if (!next.downloadDir) next.downloadDir = baseDefaults.downloadDir;
    return next;
  }

  function persist() {
    try {
      fs.mkdirSync(userData, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    } catch {
      /* a failed settings write must never break conversion */
    }
  }

  return {
    get() { return { ...data }; },
    update(patch) {
      data = sanitize(patch, data);
      persist();
      return { ...data };
    },
    reset() {
      data = { ...baseDefaults };
      persist();
      return { ...data };
    },
    defaults: { ...baseDefaults },
  };
}

module.exports = { createSettingsStore, ALLOWED_QUALITIES, ALLOWED_THEMES };
