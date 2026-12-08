import type { FolioApi } from '../preload/index';

declare global {
  interface Window {
    folio: FolioApi;
  }
}

export {};
