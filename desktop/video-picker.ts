import { ipcRenderer } from 'electron';
import type { VideoPickerState } from './shared';
import { mountVideoPicker } from './services/video-picker-dom';

let picker: ReturnType<typeof mountVideoPicker> | undefined;
ipcRenderer.on('video-picker:state', (_event, state: VideoPickerState | null) => {
  if (!state) {
    picker?.dispose();
    picker = undefined;
    return;
  }
  picker ??= mountVideoPicker(card => ipcRenderer.send('video-picker:toggle', card));
  picker.update(state);
});
