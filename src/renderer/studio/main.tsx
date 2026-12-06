import { createRoot } from 'react-dom/client';
import '../styles.css';
import { isBrowserDesktopMode } from '../lib/api';
import { bootstrapCloudAuth } from '../lib/cloudAuth';
import { DesktopDemoShell } from '../demo/DesktopDemoShell';
import { StudioApp } from './StudioApp';

bootstrapCloudAuth();
createRoot(document.getElementById('root')!).render(isBrowserDesktopMode() ? <DesktopDemoShell /> : <StudioApp />);
