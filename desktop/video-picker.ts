import { contextBridge, ipcRenderer } from 'electron';
import type { VideoPickerState } from './shared';
import { mountVideoPicker, readVideoSearchPage } from './services/video-picker-dom';

contextBridge.exposeInIsolatedWorld(1024, 'readVideoSearchPage', readVideoSearchPage);

let picker: ReturnType<typeof mountVideoPicker> | undefined;
ipcRenderer.on('video-picker:detail', (_event, request: string, url: string) => picker?.detail(request, url));
ipcRenderer.on('video-picker:state', (_event, state: VideoPickerState | null) => {
  if (!state) {
    picker?.dispose();
    picker = undefined;
    return;
  }
  picker ??= mountVideoPicker(
    card => ipcRenderer.send('video-picker:toggle', card),
    request => ipcRenderer.invoke('video-picker:resolve', request),
    url => ipcRenderer.invoke('video-picker:check-note', url)
  );
  picker.update(state);
});
