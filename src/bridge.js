'use strict';
// Connects the screens to the shell (src-tauri). This is the whole list of things the screens may ask for.
window.boot = async () => {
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
