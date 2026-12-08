// Application menu. Menu items dispatch CommandMessages to the focused
// window; the renderer's command registry executes them. Doc-editing
// undo/redo intentionally has no menu accelerator: the renderer routes
// Cmd/Ctrl+Z itself so text inputs keep native undo.
import { app, BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron';
import type { CommandMessage } from '../shared/models';
import { getRecents } from './stores';

function send(cmd: CommandMessage): void {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  win?.webContents.send('command', cmd);
}

const cmd = (label: string, id: string, accelerator?: string, arg?: string): MenuItemConstructorOptions => ({
  label,
  accelerator,
  click: () => send({ id, arg }),
});

export function buildMenu(): void {
  const isMac = process.platform === 'darwin';

  const recentItems: MenuItemConstructorOptions[] = getRecents()
    .slice(0, 10)
    .map((r) => cmd(r.name, 'open-path', undefined, r.path));

  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' } as MenuItemConstructorOptions] : []),
    {
      label: 'File',
      submenu: [
        cmd('Open…', 'open', 'CmdOrCtrl+O'),
        {
          label: 'Open Recent',
          submenu: recentItems.length > 0 ? recentItems : [{ label: 'No recent files', enabled: false }],
        },
        { type: 'separator' },
        cmd('Save As…', 'save-as', 'CmdOrCtrl+Shift+S'),
        cmd('Save (Overwrite Original)…', 'save-overwrite', 'CmdOrCtrl+S'),
        { type: 'separator' },
        cmd('Merge Files…', 'merge'),
        cmd('Split File…', 'split'),
        cmd('Conversion Center…', 'conversion-center', 'CmdOrCtrl+Shift+C'),
        { type: 'separator' },
        cmd('Close Tab', 'close-tab', 'CmdOrCtrl+W'),
        ...(isMac ? [] : [{ role: 'quit' } as MenuItemConstructorOptions]),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        cmd('Undo Document Edit', 'undo-edit'),
        cmd('Redo Document Edit', 'redo-edit'),
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        cmd('Find…', 'find', 'CmdOrCtrl+F'),
        cmd('Find Next', 'find-next', 'CmdOrCtrl+G'),
        cmd('Find Previous', 'find-prev', 'CmdOrCtrl+Shift+G'),
      ],
    },
    {
      label: 'View',
      submenu: [
        cmd('Zoom In', 'zoom-in', 'CmdOrCtrl+='),
        cmd('Zoom Out', 'zoom-out', 'CmdOrCtrl+-'),
        cmd('Actual Size', 'zoom-actual', 'CmdOrCtrl+0'),
        cmd('Fit Width', 'fit-width', 'CmdOrCtrl+1'),
        cmd('Fit Page', 'fit-page', 'CmdOrCtrl+2'),
        { type: 'separator' },
        cmd('Continuous', 'view-continuous'),
        cmd('Single Page', 'view-single'),
        cmd('Two Pages', 'view-two'),
        cmd('Presentation', 'view-presentation', 'CmdOrCtrl+Shift+F'),
        { type: 'separator' },
        cmd('Rotate View', 'rotate-view'),
        cmd('Toggle Sidebar', 'toggle-sidebar', 'CmdOrCtrl+B'),
        cmd('Toggle Dark Mode', 'toggle-theme'),
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(process.env.FOLIO_DEVTOOLS ? [{ role: 'toggleDevTools' } as MenuItemConstructorOptions] : []),
      ],
    },
    {
      label: 'Document',
      submenu: [
        cmd('Organize Pages…', 'organizer', 'CmdOrCtrl+Shift+O'),
        cmd('Extract Pages…', 'extract'),
        cmd('OCR Searchable Copy…', 'ocr'),
        { type: 'separator' },
        cmd('Add Page Decoration…', 'page-overlays'),
        cmd('Secure Rasterized Redacted Copy…', 'secure-redaction'),
        { type: 'separator' },
        cmd('Revert Unsaved Form Edits', 'form-revert'),
        cmd('Clear Supported Form Fields…', 'form-clear'),
        cmd('Export Flattened Form Copy…', 'form-flatten-copy'),
        { type: 'separator' },
        cmd('Document Properties…', 'doc-properties'),
      ],
    },
    {
      label: 'Go',
      submenu: [
        cmd('Next Page', 'next-page'),
        cmd('Previous Page', 'prev-page'),
        { type: 'separator' },
        cmd('Next Tab', 'next-tab', 'Ctrl+Tab'),
        cmd('Previous Tab', 'prev-tab', 'Ctrl+Shift+Tab'),
        { type: 'separator' },
        cmd('Command Palette…', 'palette', 'CmdOrCtrl+K'),
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        {
          label: `Folio ${app.getVersion()}`,
          enabled: false,
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
