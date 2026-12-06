import { createRoot } from 'react-dom/client';
import '../styles.css';
import { PetApp } from './PetApp';

createRoot(document.getElementById('root')!).render(<PetApp />);
