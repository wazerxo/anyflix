const { contextBridge, ipcRenderer } = require('electron');

const call = ch => (...a) => ipcRenderer.invoke(ch, ...a);

contextBridge.exposeInMainWorld('api', {
  init: call('init'),
  scan: call('scan'),
  saveSettings: call('settings:save'),
  pickFolder: call('pickFolder'),
  subsList: call('subs:list'),
  subsLoad: call('subs:load'),
  subsAdd: call('subs:add'),
  probe: call('probe'),
  stopTranscode: call('transcode:stop'),
  saveProgress: call('progress:save'),
  setWatched: call('watched:set'),
  mylistPut: call('mylist:put'),
  mylistRemove: call('mylist:remove'),
  remoteSearch: call('remote:search'),
  remoteDetails: call('remote:details'),
  setPref: call('pref:set'),
  setSubPref: call('subPref:set'),
  tmdbSearch: call('tmdb:search'),
  tmdbApply: call('tmdb:apply'),
  showInFolder: call('showInFolder'),
  setFullscreen: call('fullscreen'),
  onScan: cb => ipcRenderer.on('scan:progress', (_e, p) => cb(p)),
  onFullscreen: cb => ipcRenderer.on('fullscreen', (_e, on) => cb(on)),
});
