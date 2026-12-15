import { createRoot } from 'react-dom/client';
import VideoWorkbenchPanel from '../renderer/VideoWorkbenchPanel';

createRoot(document.body).render(<main className="main-content main-content-wide">
  <div className="keep-alive"><VideoWorkbenchPanel notify={message => { document.title = message; }} /></div>
</main>);
