import React from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from 'App';
import 'assets/css/main.css';
// The home page's fonts, served from the site itself: Bodoni Moda whole, then
// small files with only the characters the page shows, which win over it. The
// build writes those (scripts/homeFonts.mts).
import 'assets/css/fonts.css';
import 'assets/fonts/home.css';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
