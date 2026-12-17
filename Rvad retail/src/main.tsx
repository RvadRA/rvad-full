import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Ask the browser to retain the offline database when supported. This reduces automatic eviction risk.
if ('storage' in navigator && 'persist' in navigator.storage) {
  navigator.storage.persist().then((granted) => {
    if (!granted) console.warn('RetailOS: browser did not grant persistent storage; local data may be evicted by the device.');
  }).catch((error) => console.warn('RetailOS persistent storage request failed:', error));
}

// Register the PWA shell cache. API requests are deliberately never cached by the service worker.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((error) => {
      console.error('RetailOS service worker registration failed:', error);
    });
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
