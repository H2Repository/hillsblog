/// <reference lib="webworker" />
import { Serwist } from 'serwist';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<{ url: string; revision: string | null }> | undefined;
};

try {
  importScripts('sw-auto-diary.js');
} catch (e) {
  console.warn('[SW] Failed to import sw-auto-diary.js:', e);
}

const serwist = new Serwist({
  precacheEntries: self.__WB_MANIFEST,
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: true,
});

serwist.addEventListeners();
