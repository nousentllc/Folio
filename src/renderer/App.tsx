import { useStore, useActiveTab } from './store';
import { TabsBar } from './components/TabsBar';
import { Toolbar } from './components/Toolbar';
import { StartScreen } from './components/StartScreen';
import { DocumentView } from './components/DocumentView';
import { SidebarLeft } from './components/SidebarLeft';
import { SearchBar } from './components/SearchBar';
import { OrganizerView } from './components/OrganizerView';
import { CommandPalette } from './components/CommandPalette';
import { ModalHost } from './components/ModalHost';
import { Toasts } from './components/Toasts';
import { StatusBar } from './components/StatusBar';
import { ConversionCenter } from './components/ConversionCenter';

export function App(): JSX.Element {
  const tab = useActiveTab();
  const leftPanelOpen = useStore((s) => s.leftPanelOpen);
  const organizerOpen = useStore((s) => s.organizerOpen);
  const paletteOpen = useStore((s) => s.paletteOpen);
  const presentation = useStore((s) => s.presentation);
  const conversionOpen = useStore((s) => s.conversionOpen);

  return (
    <div className={`app${presentation ? ' presentation' : ''}`}>
      <TabsBar />
      {tab ? (
        <>
          <Toolbar />
          <div className="workspace">
            {leftPanelOpen && !tab.loadError && <SidebarLeft key={tab.id} />}
            <div className="viewer-area">
              {tab.loadError ? (
                <div className="load-error">
                  <h2>Cannot display document</h2>
                  <p>{tab.loadError}</p>
                </div>
              ) : (
                <DocumentView key={`${tab.id}`} />
              )}
              {tab.search.open && !organizerOpen && <SearchBar key={`s-${tab.id}`} />}
            </div>
          </div>
          <StatusBar />
        </>
      ) : (
        <StartScreen />
      )}
      {organizerOpen && tab && !tab.loadError && <OrganizerView key={`org-${tab.id}-${tab.docVersion}`} />}
      {conversionOpen && <ConversionCenter />}
      {paletteOpen && <CommandPalette />}
      <ModalHost />
      <Toasts />
    </div>
  );
}
