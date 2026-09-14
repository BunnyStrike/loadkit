import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';

const container = document.getElementById('root');
if (!container) {
  // The shell in index.html always ships this element; if it is missing the
  // build itself is broken, so fail loudly rather than silently no-op.
  throw new Error('rigbench console: #root element missing from the page shell');
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
