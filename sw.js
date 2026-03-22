/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

const CACHE_NAME = 'ai-copilot-cache-v1';
// Define the core assets that make up the "app shell".
const APP_SHELL_URLS = [
  '/',
  '/index.html',
  '/index.css',
  '/index.tsx', // In this dev environment, we cache the source.
];

// Install the service worker and cache the app shell.
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => {
        console.log('Service Worker: Caching App Shell');
        return cache.addAll(APP_SHELL_URLS);
      })
      .then(() => self.skipWaiting()) // Force the waiting service worker to become the active service worker.
  );
});

// Clean up old caches on activation.
self.addEventListener('activate', (event) => {
  const cacheWhitelist = [CACHE_NAME];
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cacheName) => {
          if (cacheWhitelist.indexOf(cacheName) === -1) {
            console.log('Deleting old cache:', cacheName);
            return caches.delete(cacheName);
          }
        })
      );
    })
    .then(() => self.clients.claim()) // Take control of all clients immediately.
  );
});

// Intercept fetch requests.
self.addEventListener('fetch', (event) => {
  // We only handle GET requests.
  if (event.request.method !== 'GET') {
    return;
  }

  const url = new URL(event.request.url);

  // Strategy: Ignore cross-origin requests (e.g., for APIs, external scripts).
  // Let the browser handle them directly. This is the safest way to avoid
  // interfering with API calls that have their own CORS and caching policies.
  if (url.origin !== self.location.origin) {
    return; // Do not intercept. Let the browser handle it.
  }

  // Strategy: Cache-first, falling back to network for same-origin requests (app shell).
  // This ensures the app loads quickly from the cache and works offline.
  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      // If a response is found in the cache, return it.
      if (cachedResponse) {
        return cachedResponse;
      }

      // If the request is not in the cache, fetch it from the network.
      return fetch(event.request).then((networkResponse) => {
        // Clone the response stream because we need to use it twice:
        // once for the cache and once to return to the browser.
        const responseToCache = networkResponse.clone();
        
        caches.open(CACHE_NAME).then((cache) => {
          // Cache the newly fetched response for future requests.
          cache.put(event.request, responseToCache);
        });

        // Return the network response to the browser.
        return networkResponse;
      });
    })
  );
});
