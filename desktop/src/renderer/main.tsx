import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import { applyTheme, loadTheme } from './theme';

// 첫 화면부터 테마가 맞도록 렌더 전에 적용
applyTheme(loadTheme());

createRoot(document.getElementById('root')!).render(<App />);
