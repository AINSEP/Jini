const { ipcRenderer } = require('electron');

ipcRenderer.once('probe', async () => {
  const value = await ipcRenderer.invoke('read-preference', false);
  try {
    await ipcRenderer.invoke('read-preference', true);
    ipcRenderer.send('probe-result', { value });
  } catch (error) {
    ipcRenderer.send('probe-result', { value, error: error.message, errorId: error.errorId });
  }
});
