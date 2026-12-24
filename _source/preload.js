'use strict';
// The only things the page may ask the desktop shell to do.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  loadStateSync: () => ipcRenderer.sendSync('state:load'),
  loadNote: () => ipcRenderer.sendSync('state:note'),          // '' normally; 'restored-from-safety-copy' if the data file was damaged
  saveState: json => ipcRenderer.sendSync('state:save', json), // true / false: did it reach the disk?
  dataPath: () => ipcRenderer.sendSync('state:path'),
  getPrefs: () => ipcRenderer.invoke('prefs:get'),
  setPrefs: prefs => ipcRenderer.invoke('prefs:set', prefs),
  setAttention: n => ipcRenderer.send('attention', n),
  notify: (title, body) => ipcRenderer.send('notify', String(title), String(body)),
  showWindow: () => ipcRenderer.send('window:show'),
  setLang: lang => ipcRenderer.send('lang:set', lang === 'ar' ? 'ar' : 'en'),   // tray menu and tooltips follow the app language
});
