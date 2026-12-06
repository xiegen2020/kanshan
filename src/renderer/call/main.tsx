import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles.css';
import { PhoneCallApp } from './PhoneCallApp';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PhoneCallApp />
  </StrictMode>,
);
