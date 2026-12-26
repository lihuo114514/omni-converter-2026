'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

async function call(channel, ...args) {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (res && res.__omniResult) {
    if (res.ok) return res.data;
    throw new Error(res.error || '操作失败');
  }
  return res;
}

function subscribe(channel, callback) {
  const listener = (_event, payload) => {
    try { callback(payload); } catch (err) { console.error(err); }
  };
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api = {
  platform: process.platform,
  mediaUrl: (filePath) => `omni-media://audio?path=${encodeURIComponent(String(filePath || ''))}`,
  getPathForFile: (file) => webUtils.getPathForFile(file),
  app: {
    info: () => call('app:info'),
    openDataDir: () => call('app:openDataDir'),
    clearCoverCache: () => call('app:clearCoverCache'),
  },
  window: {
    minimize: () => call('window:minimize'),
    toggleMaximize: () => call('window:toggleMaximize'),
    close: () => call('window:close'),
    isMaximized: () => call('window:isMaximized'),
    onMaximizedChange: (cb) => subscribe('window:maximized', cb),
  },
  settings: {
    get: () => call('settings:get'),
    update: (patch) => call('settings:update', patch),
    reset: () => call('settings:reset'),
  },
  dialog: {
    pickFiles: () => call('dialog:pickFiles'),
    pickFolders: () => call('dialog:pickFolders'),
    pickDirectory: () => call('dialog:pickDirectory'),
    pickMediaFiles: () => call('dialog:pickMediaFiles'),
  },
  files: {
    scan: (paths) => call('files:scan', paths),
    readLyrics: (sourcePath) => call('files:readLyrics', sourcePath),
    onScanProgress: (cb) => subscribe('scan:progress', cb),
  },
  media: {
    scan: (paths) => call('media:scan', paths),
    process: (payload) => call('media:process', payload),
    onProgress: (cb) => subscribe('media:progress', cb),
  },
  watcher: {
    getPending: () => call('watch:getPending'),
    dismiss: (paths) => call('watch:dismiss', paths),
    checkNow: () => call('watch:checkNow'),
    onNewFiles: (cb) => subscribe('watch:newFiles', cb),
  },
  lyrics: {
    inventory: () => call('lyrics:inventory'),
    embed: (keys, deleteSidecar = false) => call('lyrics:embed', { keys, deleteSidecar }),
    clearEmbedded: (keys) => call('lyrics:clearEmbedded', { keys }),
    lookup: (targets) => call('lyrics:lookup', targets),
    onLookupProgress: (cb) => subscribe('lyrics:lookupProgress', cb),
    download: (payload) => call('lyrics:download', payload),
    duplicates: () => call('lyrics:duplicates'),
  },
  undo: {
    status: () => call('undo:status'),
    perform: () => call('undo:perform'),
    onChanged: (cb) => subscribe('undo:changed', cb),
  },
  updater: {
    status: () => call('updater:status'),
    check: () => call('updater:check'),
    download: () => call('updater:download'),
    install: () => call('updater:install'),
    onStatus: (cb) => subscribe('updater:status', cb),
  },
  convert: {
    start: (items) => call('convert:start', items),
    cancel: (jobId) => call('convert:cancel', jobId),
    getState: () => call('convert:state'),
    onUpdate: (cb) => subscribe('convert:update', cb),
  },
  history: {
    list: () => call('history:list'),
    clear: () => call('history:clear'),
    remove: (id) => call('history:remove', id),
    onChanged: (cb) => subscribe('history:changed', cb),
  },
  library: {
    state: () => call('library:state'),
    rescan: () => call('library:rescan'),
    addSources: (payload) => call('library:addSources', payload),
    removeRoot: (id) => call('library:removeRoot', id),
    clearSources: () => call('library:clearSources'),
    match: (songs) => call('library:match', songs),
    organize: (opts) => call('library:organize', opts),
    renamePreview: (opts) => call('library:renamePreview', opts),
    renameApply: (opts) => call('library:renameApply', opts),
    findDuplicates: () => call('library:findDuplicates'),
    trashFiles: (paths) => call('library:trashFiles', paths),
    planArtistCopyCleanup: () => call('library:planArtistCopyCleanup'),
    cleanupRedundantArtistCopies: () => call('library:cleanupRedundantArtistCopies'),
    analyzeArtists: (artists) => call('library:analyzeArtists', artists),
    setArtistDecisions: (decisions) => call('library:setArtistDecisions', decisions),
    onUpdate: (cb) => subscribe('library:update', cb),
    onProgress: (cb) => subscribe('library:progress', cb),
  },
  discovery: {
    start: (opts) => call('discovery:start', opts),
    cancel: (jobId) => call('discovery:cancel', jobId),
    detectNetease: () => call('discovery:detectNetease'),
    onEvent: (cb) => subscribe('discovery:event', cb),
  },
  tags: {
    update: (payload) => call('tags:update', payload),
  },
  ai: {
    getConfig: () => call('ai:getConfig'),
    updateConfig: (patch) => call('ai:updateConfig', patch),
    test: () => call('ai:test'),
    completeLibrary: (keys) => call('ai:completeLibrary', { keys }),
    applyCompletion: (edits) => call('ai:applyCompletion', { edits }),
    undoLast: () => call('ai:undoLast'),
    cancelComplete: () => call('ai:cancelComplete'),
    onProgress: (cb) => subscribe('ai:progress', cb),
  },
  metadata: {
    lookup: (targets) => call('metadata:lookup', targets),
    releaseDate: (payload) => call('metadata:releaseDate', payload),
    applyLocal: (edits) => call('metadata:applyLocal', { edits }),
    applyNcm: (edits) => call('metadata:applyNcm', { edits }),
  },
  shell: {
    showItemInFolder: (filePath) => call('shell:showItemInFolder', filePath),
    openPath: (filePath) => call('shell:openPath', filePath),
  },
  netease: {
    session: (opts) => call('netease:session', opts),
    qrCreate: () => call('netease:qrCreate'),
    qrCheck: (key) => call('netease:qrCheck', key),
    logout: () => call('netease:logout'),
    search: (payload) => call('netease:search', payload),
    searchArtists: (payload) => call('netease:searchArtists', payload),
    searchAlbums: (payload) => call('netease:searchAlbums', payload),
    artistSongs: (payload) => call('netease:artistSongs', payload),
    artistAlbums: (payload) => call('netease:artistAlbums', payload),
    albumDetails: (id) => call('netease:albumDetails', id),
    playlists: () => call('netease:playlists'),
    user: (uid) => call('netease:user', uid),
    playlistTracks: (payload) => call('netease:playlistTracks', payload),
    downloadStart: (tracks) => call('netease:downloadStart', tracks),
    downloadCancel: (jobId) => call('netease:downloadCancel', jobId),
    downloadState: () => call('netease:downloadState'),
    onDownloadUpdate: (cb) => subscribe('download:update', cb),
    onSessionChange: (cb) => subscribe('session:changed', cb),
  },
};

contextBridge.exposeInMainWorld('omni', api);
