import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { controllers, useApp } from './store/app';

// Debug handle for development/QA only (not included in production builds)
if (import.meta.env.DEV) (window as any).__kestrel = { controllers, useApp };

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
