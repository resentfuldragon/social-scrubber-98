/**
 * Stand-in Bluesky for the real-Firefox test (development only, never shipped).
 *
 * Serves, over HTTPS on port 443 of this machine:
 *  - bsky.app pages with the markers of Bluesky's open-source web app
 *    (Profile link, postThreadItem-by-<handle>, postDropdownBtn,
 *    postDropdownDeleteBtn, confirmModal/confirmBtn, "Post deleted" toast);
 *  - the public AT Protocol endpoints the extension reads
 *    (public.api.bsky.app, plc.directory and a PDS), answered by the same
 *    simulated network the unit tests use.
 *
 * Firefox is pointed here with the `network.dns.localDomains` pref and a
 * WebDriver session that accepts this self-signed certificate. No real
 * account or Bluesky server is involved.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeAtproto, ME, OTHER, PDS } from '../../../packages/platform-bluesky/tests/fake-bluesky.ts';

export const FAKE_BLUESKY_HOSTS = ['bsky.app', 'public.api.bsky.app', 'plc.directory', new URL(PDS).host];

export interface FakeBluesky {
  net: FakeAtproto;
  /** Every path the extension requested on bsky.app (in order). */
  pages: string[];
  close(): Promise<void>;
}

function selfSignedCert(): { key: Buffer; cert: Buffer } {
  const dir = mkdtempSync(join(tmpdir(), 'ss98-fake-bsky-'));
  const san = FAKE_BLUESKY_HOSTS.map((h) => `DNS:${h}`).join(',');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=bsky.app', '-addext', `subjectAltName=${san}`, '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' });
  return { key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Behaviour of Bluesky's post menu, delete prompt and toast, run inside the page. */
const PAGE_SCRIPT = `
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-testid="postDropdownBtn"]');
  if (btn) {
    const anchor = btn.closest('[data-testid^="postThreadItem-by-"]');
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    for (const [id, label] of [['postDropdownTranslateBtn', 'Translate'], ['postDropdownCopyTextBtn', 'Copy post text'], ['postDropdownDeleteBtn', 'Delete post']]) {
      const mi = document.createElement('div');
      mi.setAttribute('role', 'menuitem');
      mi.dataset.testid = id;
      mi.textContent = label;
      mi.addEventListener('click', () => { menu.remove(); if (id === 'postDropdownDeleteBtn') openPrompt(anchor); });
      menu.appendChild(mi);
    }
    setTimeout(() => document.body.appendChild(menu), 50);
  }
});
function openPrompt(anchor) {
  const dlg = document.createElement('div');
  dlg.setAttribute('role', 'dialog');
  dlg.dataset.testid = 'confirmModal';
  const title = document.createElement('h2');
  title.textContent = 'Delete this post?';
  dlg.appendChild(title);
  const ok = document.createElement('button');
  ok.dataset.testid = 'confirmBtn';
  ok.textContent = 'Delete';
  ok.addEventListener('click', async () => {
    dlg.remove();
    const res = await fetch('/__delete/' + anchor.dataset.rkey, { method: 'POST' });
    const li = document.createElement('li');
    li.setAttribute('data-sonner-toast', '');
    li.textContent = res.ok ? 'Post deleted' : 'Failed to delete post, please try again';
    if (res.ok) anchor.remove();
    document.getElementById('toasts').appendChild(li);
  });
  const cancel = document.createElement('button');
  cancel.textContent = 'Cancel';
  cancel.addEventListener('click', () => dlg.remove());
  dlg.append(ok, cancel);
  setTimeout(() => document.body.appendChild(dlg), 50);
}`;

function bskyPage(net: FakeAtproto, path: string): string {
  const nav = `<nav><a href="/" role="link" aria-label="Home">Home</a> <a href="/profile/${ME.handle}" role="link" aria-label="Profile">Profile</a></nav>`;
  let main = '<div>Following feed</div>';
  const m = /^\/profile\/([^/]+)\/post\/([^/]+)$/.exec(path);
  if (m) {
    const post = net.posts.find((p) => p.rkey === decodeURIComponent(m[2]!) && !p.deleted);
    if (!post) main = '<div>Post not found</div>';
    else {
      const parent = post.replyTo ? `<a data-testid="postThreadItem-by-${OTHER.handle}" href="/profile/${OTHER.handle}/post/${post.replyTo.rkey}">[fixture] the parent post</a>` : '';
      main = `${parent}<div data-testid="postThreadItem-by-${ME.handle}" data-rkey="${esc(post.rkey)}"><div>${esc(post.text)}</div><button data-testid="postDropdownBtn" aria-label="Open post options menu">…</button></div>`;
    }
  }
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Bluesky (stand-in)</title></head><body>${nav}<main>${main}</main><ol id="toasts"></ol><script>${PAGE_SCRIPT}</script></body></html>`;
}

export async function startFakeBluesky(opts: { posts: number }): Promise<FakeBluesky> {
  const net = new FakeAtproto().seed(opts.posts);
  const pages: string[] = [];
  const server: Server = createServer(selfSignedCert(), (req, res) => {
    void (async () => {
      const host = (req.headers.host ?? '').replace(/:443$/, '');
      const url = new URL(req.url ?? '/', `https://${host}`);
      if (host === 'bsky.app') {
        const del = /^\/__delete\/([^/]+)$/.exec(url.pathname);
        if (del && req.method === 'POST') {
          const post = net.posts.find((p) => p.rkey === decodeURIComponent(del[1]!) && !p.deleted);
          if (post) post.deleted = true;
          res.writeHead(post ? 204 : 404).end();
          return;
        }
        pages.push(url.pathname);
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(bskyPage(net, url.pathname));
        return;
      }
      const r = await net.fetch(url.href);
      res.writeHead(r.status, Object.fromEntries(r.headers)).end(Buffer.from(await r.arrayBuffer()));
    })().catch((e: unknown) => res.writeHead(500).end(String(e)));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(443, '127.0.0.1', () => resolve());
  });
  return { net, pages, close: () => new Promise<void>((r) => server.close(() => r())) };
}
