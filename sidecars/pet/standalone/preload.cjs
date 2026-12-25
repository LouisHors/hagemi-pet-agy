'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, handler) {
  if (typeof handler !== 'function') return () => {};
  const listener = (_event, payload) => handler(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('hagemiDesktop', {
  setLayout(req) {
    return ipcRenderer.invoke('hagemi:layout', req || {});
  },
  onLayout(handler) {
    return subscribe('hagemi:layout-state', handler);
  },
  setBusy(active) {
    ipcRenderer.send('hagemi:busy', !!active);
  },
  dragStart() {
    ipcRenderer.send('hagemi:drag-start');
  },
  dragMove() {
    ipcRenderer.send('hagemi:drag-move');
  },
  dragEnd() {
    ipcRenderer.send('hagemi:drag-end');
  },
  setBubbleRect(rect) {
    ipcRenderer.send('hagemi:bubble-rect', rect || null);
  },
  onCursor(handler) {
    return subscribe('hagemi:cursor', handler);
  },
  openExternal(url) {
    ipcRenderer.send('hagemi:open-external', String(url || ''));
  },
});
