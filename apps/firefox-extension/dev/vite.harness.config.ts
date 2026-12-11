import { resolve } from 'node:path';
import { defineConfig } from 'vite';

/** Development harness server (fixture data only). Not used for the extension build. */
export default defineConfig({
  root: resolve(import.meta.dirname),
  publicDir: resolve(import.meta.dirname, '../public'),
  server: { port: 5198, strictPort: false, host: '127.0.0.1', fs: { allow: [resolve(import.meta.dirname, '../../..')] } },
  logLevel: 'warn',
});
