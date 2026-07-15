import './styles/globals.css';
import './styles/tokens.css';
import { createRoot } from 'react-dom/client';
import { Provider } from 'jotai';
import { App } from './App';
createRoot(document.getElementById('root')!).render(<Provider><App /></Provider>);
