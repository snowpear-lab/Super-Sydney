import { createRoot } from 'react-dom/client';
import { CollectorTab } from '../renderer/video/CollectorTab';

const noop = () => {};
void window.sydney.listVideoPlatforms().then(platforms => {
  createRoot(document.body).render(<CollectorTab platforms={platforms} overlay={false} onBusyChange={noop}
    managePlatforms={noop} notify={message => { document.title = message; }} />);
});
