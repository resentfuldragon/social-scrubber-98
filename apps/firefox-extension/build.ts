/**
 * Build the Firefox extension into dist/ and (with --package) create:
 *   artifacts/social-scrubber-98-<version>-firefox-unsigned.zip  (load or submit for signing)
 *   artifacts/social-scrubber-98-<version>-source.zip            (source for add-on review)
 *
 * Extension pages are ES modules; the background event page and content
 * scripts are classic IIFE bundles. Output is not minified so reviewers can
 * read it.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { build, type InlineConfig } from 'vite';

const APP = import.meta.dirname;
const REPO = resolve(APP, '../..');
const DIST = join(APP, 'dist');
const TARGET = 'firefox140';
const pkg = JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')) as { version: string };

const common: InlineConfig = {
  configFile: false,
  logLevel: 'warn',
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
};

async function buildPages(): Promise<void> {
  await build({
    ...common,
    root: join(APP, 'src'),
    base: './',
    publicDir: join(APP, 'public'),
    build: {
      outDir: DIST,
      emptyOutDir: true,
      target: TARGET,
      minify: false,
      sourcemap: false,
      modulePreload: { polyfill: false },
      cssCodeSplit: true,
      assetsInlineLimit: 0,
      rollupOptions: {
        input: {
          dashboard: join(APP, 'src/dashboard/index.html'),
          popup: join(APP, 'src/popup/index.html'),
          settings: join(APP, 'src/settings/index.html'),
        },
      },
    },
  });
}

async function buildScript(entry: string, fileName: string, name: string): Promise<void> {
  await build({
    ...common,
    publicDir: false,
    build: {
      outDir: DIST,
      emptyOutDir: false,
      target: TARGET,
      minify: false,
      sourcemap: false,
      lib: { entry: join(APP, entry), formats: ['iife'], name, fileName: () => fileName },
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  });
}

function writeManifest(): Record<string, unknown> {
  const manifest = JSON.parse(readFileSync(join(APP, 'manifest.json'), 'utf8')) as Record<string, unknown>;
  manifest.version = pkg.version;
  writeFileSync(join(DIST, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/** Fail the build if the manifest references files that were not produced. */
function verify(manifest: Record<string, unknown>): void {
  const refs = new Set<string>();
  const walk = (v: unknown): void => {
    if (typeof v === 'string' && /\.(js|html|png)$/.test(v) && !v.startsWith('http')) refs.add(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(manifest);
  refs.add('content/reddit-agent.js');
  refs.add('content/youtube-agent.js');
  refs.add('content/x-agent.js');
  refs.add('content/bluesky-agent.js');
  const missing = [...refs].filter((r) => !existsSync(join(DIST, r)));
  if (missing.length) throw new Error(`Build is missing files referenced by the manifest: ${missing.join(', ')}`);
  // No remote code: extension pages must only load local scripts.
  for (const f of listFiles(DIST).filter((f) => f.endsWith('.html'))) {
    const html = readFileSync(f, 'utf8');
    if (/<script[^>]+src=["']https?:/i.test(html)) throw new Error(`${relative(DIST, f)} loads a remote script.`);
    if (/<script(?![^>]*\bsrc=)[^>]*>[^<]+<\/script>/i.test(html)) throw new Error(`${relative(DIST, f)} contains an inline script (blocked by CSP).`);
  }
}

function listFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) listFiles(p, out);
    else out.push(p);
  }
  return out;
}

// ---------------------------------------------------------------- zip writer

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Minimal deterministic ZIP (deflate) writer — no external dependencies. */
export function zip(files: { name: string; data: Buffer }[]): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  // Fixed timestamp (1980-01-01) so builds are reproducible.
  const dosTime = 0;
  const dosDate = (0 << 9) | (1 << 5) | 1;
  for (const f of files.sort((a, b) => a.name.localeCompare(b.name))) {
    const name = Buffer.from(f.name.replace(/\\/g, '/'), 'utf8');
    const comp = deflateRawSync(f.data, { level: 9 });
    const crc = crc32(f.data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(0x0800, 6);
    h.writeUInt16LE(8, 8);
    h.writeUInt16LE(dosTime, 10);
    h.writeUInt16LE(dosDate, 12);
    h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(comp.length, 18);
    h.writeUInt32LE(f.data.length, 22);
    h.writeUInt16LE(name.length, 26);
    h.writeUInt16LE(0, 28);
    local.push(h, name, comp);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(8, 10);
    c.writeUInt16LE(dosTime, 12);
    c.writeUInt16LE(dosDate, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(comp.length, 20);
    c.writeUInt32LE(f.data.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += h.length + name.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

function zipDir(dir: string, filter: (rel: string) => boolean = () => true): Buffer {
  const files = listFiles(dir)
    .map((p) => ({ rel: relative(dir, p), p }))
    .filter((f) => filter(f.rel))
    .map((f) => ({ name: f.rel, data: readFileSync(f.p) }));
  return zip(files);
}

const SOURCE_EXCLUDE = /(^|[\\/])(node_modules|dist|artifacts|\.git|\.vite|coverage|screenshots)([\\/]|$)|\.DS_Store$/;

async function main(): Promise<void> {
  const t0 = Date.now();
  rmSync(DIST, { recursive: true, force: true });
  await buildPages();
  await buildScript('src/background/index.ts', 'background.js', 'SS98Background');
  await buildScript('src/content-scripts/reddit-agent.ts', 'content/reddit-agent.js', 'SS98RedditAgent');
  await buildScript('src/content-scripts/youtube-agent.ts', 'content/youtube-agent.js', 'SS98YouTubeAgent');
  await buildScript('src/content-scripts/x-agent.ts', 'content/x-agent.js', 'SS98XAgent');
  await buildScript('src/content-scripts/bluesky-agent.ts', 'content/bluesky-agent.js', 'SS98BlueskyAgent');
  const manifest = writeManifest();
  verify(manifest);
  const files = listFiles(DIST);
  const size = files.reduce((a, f) => a + statSync(f).size, 0);
  console.log(`Built ${files.length} files (${(size / 1024).toFixed(0)} KiB) into ${relative(REPO, DIST)} in ${Date.now() - t0} ms.`);

  if (process.argv.includes('--package')) {
    const out = join(REPO, 'artifacts');
    mkdirSync(out, { recursive: true });
    const ext = join(out, `social-scrubber-98-${pkg.version}-firefox-unsigned.zip`);
    writeFileSync(ext, zipDir(DIST));
    const src = join(out, `social-scrubber-98-${pkg.version}-source.zip`);
    writeFileSync(src, zipDir(REPO, (rel) => !SOURCE_EXCLUDE.test(rel)));
    mkdirSync(dirname(ext), { recursive: true });
    console.log(`Packaged:\n  ${relative(REPO, ext)} (${(statSync(ext).size / 1024).toFixed(0)} KiB)\n  ${relative(REPO, src)} (${(statSync(src).size / 1024).toFixed(0)} KiB)`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
