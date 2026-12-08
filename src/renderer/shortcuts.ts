// Renderer-level keyboard handling for keys that must be focus-aware
// (menu accelerators cover the rest). Cmd/Ctrl+Z stays native inside inputs.
import { runCommand } from './commands';
import { useStore, activeTab } from './store';
import { undo, redo } from './actions';

function inEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' ||
    target.isContentEditable
  );
}

export function installShortcuts(): void {
  window.addEventListener('keydown', (e) => {
    const st = useStore.getState();
    const mod = e.metaKey || e.ctrlKey;

    if (e.key === 'Escape') {
      if (st.paletteOpen) {
        useStore.setState({ paletteOpen: false });
        return;
      }
      if (st.modal) return; // modals handle their own Escape
      if (st.organizerOpen) {
        useStore.setState({ organizerOpen: false });
        return;
      }
      const t = activeTab(st);
      if (t?.search.open) {
        st.patchSearch(t.id, { open: false });
        return;
      }
      if (st.tool !== 'select') {
        useStore.setState({ tool: 'select' });
      }
      return;
    }

    if (inEditable(e.target)) return;

    if (mod && !e.shiftKey && e.key.toLowerCase() === 'z') {
      const t = activeTab(st);
      if (t) {
        e.preventDefault();
        undo(t.id);
      }
      return;
    }
    if (mod && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) {
      const t = activeTab(st);
      if (t) {
        e.preventDefault();
        redo(t.id);
      }
      return;
    }

    const t = activeTab(st);
    if (t && !st.organizerOpen && !st.paletteOpen && !st.modal) {
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        if (t.viewMode !== 'continuous' || st.presentation) {
          e.preventDefault();
          runCommand('next-page');
        }
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        if (t.viewMode !== 'continuous' || st.presentation) {
          e.preventDefault();
          runCommand('prev-page');
        }
      }
    }
  });
}
