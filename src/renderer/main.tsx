import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './App';
import { boot, prepareAppClose } from './actions';
import { runCommand } from './commands';
import { installShortcuts } from './shortcuts';
import { useStore } from './store';

// Theme: resolve system/light/dark onto <html data-theme>.
function applyTheme(): void {
  const { theme } = useStore.getState().settings;
  const resolved =
    theme === 'system'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : theme;
  document.documentElement.dataset.theme = resolved;
}

useStore.subscribe(applyTheme);
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
applyTheme();

window.folio.onCommand((cmd) => runCommand(cmd.id, cmd.arg));
window.folio.onAppCloseRequested(() => void prepareAppClose());
installShortcuts();

window.addEventListener('error', (e) => {
  window.folio.log('error', 'uncaught', { message: e.message, source: e.filename, line: e.lineno });
});
window.addEventListener('unhandledrejection', (e) => {
  window.folio.log('error', 'unhandledrejection', { message: String(e.reason) });
});

// Drag & drop PDF opening, anywhere in the window.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  const files = e.dataTransfer?.files;
  if (!files) return;
  for (const file of Array.from(files)) {
    if (!file.name.toLowerCase().endsWith('.pdf')) continue;
    const path = window.folio.getPathForFile(file);
    if (path) runCommand('open-path', path);
  }
});

void boot();

createRoot(document.getElementById('root')!).render(<App />);
