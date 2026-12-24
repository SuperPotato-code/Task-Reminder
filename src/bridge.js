'use strict';
// Connects the screens to the shell: src-tauri on Windows, android/ on a phone.
// This is the whole list of things the screens may ask for.
window.boot = async () => {
  if (window.AndroidBridge) return phoneShell(window.AndroidBridge);
  const { core, event } = window.__TAURI__;
  const invoke = core.invoke;
  return {
    ...(await invoke('boot')),
    saveData: json => invoke('save_data', { json }),
    saveSettings: settings => invoke('save_settings', { settings }),
    setAttention: n => invoke('set_attention', { n }),
    notify: (title, body) => invoke('notify', { title, body }),
    setZoom: factor => invoke('set_zoom', { factor }),
    setTheme: theme => invoke('set_theme', theme),
    exportFile: (name, contents) => invoke('export_file', { name, contents }),
    checkUpdate: () => invoke('check_update'),
    installUpdate: () => invoke('install_update'),
    ready: () => invoke('ready'),
    on: (name, handler) => event.listen(name, e => handler(e.payload)),
  };
};

function phoneShell(native) {
  const waiting = new Map(), handlers = {};
  let last = 0;
  // answers that take a while come back through here
  const later = ask => new Promise((resolve, reject) => { waiting.set(++last, { resolve, reject }); ask(last); });
  window.__android = {
    done(id, ok, value) { const w = waiting.get(id); if (!w) return; waiting.delete(id); if (ok) w.resolve(value); else w.reject(new Error(value)); },
    emit(name) { for (const handler of handlers[name] || []) handler(); },
    back: null,                                  // set by the screens
  };
  return {
    ...JSON.parse(native.boot()),
    platform: 'android',
    saveData: async json => native.saveData(json),
    saveSettings: async settings => native.saveSettings(JSON.stringify(settings)),
    setAttention: () => {},                      // there is no tray icon on a phone
    notify: (title, body) => native.notify(title, body),
    plan: json => native.plan(json),             // every reminder still to come: the phone rings them
    customSound: (key, base64) => native.customSound(key, base64),
    status: () => JSON.parse(native.status()),
    openSettings: what => native.openSettings(what),
    setZoom: () => {},
    setTheme: theme => native.setTheme(theme.caption, !!theme.dark),
    exportFile: (name, contents) => later(id => native.exportFile(id, name, contents)),
    checkUpdate: () => later(id => native.checkUpdate(id)),
    openDownloadPage: () => later(id => native.openDownloadPage(id)),
    ready: async () => native.ready(),
    on: (name, handler) => (handlers[name] ||= []).push(handler),
  };
}
