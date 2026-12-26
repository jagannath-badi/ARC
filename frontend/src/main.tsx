import { StrictMode, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import 'katex/dist/katex.min.css'
import App from './App.tsx'

// Remove retired browser tokens without reading their values.
try {
  localStorage.removeItem('arc_token');
  localStorage.removeItem('circuitsnap_token');
} catch {
  // The browser can disable access to local storage.
}

const isDevVisualPreview =
  import.meta.env.DEV &&
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('arc_visual_preview') === '1';

const VisualGalleryPreview = isDevVisualPreview
  ? lazy(() => import('./dev/VisualGalleryPreview.tsx').then((m) => ({ default: m.VisualGalleryPreview })))
  : null;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {VisualGalleryPreview ? (
      <Suspense fallback={null}>
        <VisualGalleryPreview />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>,
)
