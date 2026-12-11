/**
 * SIMULATED Google My Activity "Your YouTube comments" page for automated
 * tests. Its structure follows publicly reported characteristics of the real
 * page (obfuscated class names, "Delete activity item" aria-labels, date group
 * headings, infinite scrolling, an end-of-list message, a toast after
 * deletion). It is NOT a copy of Google's markup and passing tests here does
 * not prove the live page behaves the same way.
 */
import { JSDOM } from 'jsdom';

export interface FakeYtComment {
  lc: string | null;
  text: string;
  video: string;
  videoId: string;
  at: Date;
  reply: boolean;
  deleted: boolean;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function dayLabel(d: Date, now: Date): string {
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86_400_000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  const base = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return d.getFullYear() === now.getFullYear() ? base : `${base}, ${d.getFullYear()}`;
}

function timeLabel(d: Date): string {
  let h = d.getHours();
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${String(d.getMinutes()).padStart(2, '0')} ${ap}`;
}

export class FakeMyActivity {
  readonly dom: JSDOM;
  comments: FakeYtComment[] = [];
  account: { name: string; email: string } | null = { name: 'Fixture Person', email: 'fixture.person@gmail.com' };
  pageSize = 20;
  rendered = 0;
  visible = true;
  confirmDialog = true;
  private dialogShown = false;
  dropDeletes: (c: FakeYtComment) => boolean = () => false;
  breakStructure = false;
  url = 'https://myactivity.google.com/page?hl=en&utm_medium=web&utm_source=youtube&page=youtube_comments';
  readonly now: Date;
  clicks = 0;

  constructor(now = new Date()) {
    this.now = now;
    this.dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', { url: this.url });
  }

  get document(): Document {
    return this.dom.window.document;
  }

  seed(n: number): this {
    for (let i = 0; i < n; i++) {
      const at = new Date(this.now.getTime() - i * 5 * 3_600_000 - 60_000);
      this.comments.push({
        lc: i % 4 === 3 ? null : `Ugx${i.toString(36)}AaBb${i % 5 === 0 ? `.reply${i}` : ''}`,
        text: `[fixture] youtube comment ${i}${i % 6 === 0 ? '\nwith a second line' : ''}`,
        video: `Fixture video ${i % 7}`,
        videoId: `vid${i % 7}`,
        at,
        reply: i % 5 === 0,
        deleted: false,
      });
    }
    return this;
  }

  private el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
    const e = this.document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text !== undefined) e.textContent = text;
    return e;
  }

  /** (Re)load the page: renders the first page of live comments. */
  load(): void {
    const body = this.document.body;
    while (body.firstChild) body.removeChild(body.firstChild);
    this.rendered = 0;
    this.dialogShown = false;
    const header = this.el('header', { class: 'gb_x' });
    if (this.account) {
      header.appendChild(this.el('a', { 'aria-label': `Google Account: ${this.account.name}  \n(${this.account.email})`, href: 'https://accounts.google.com/SignOutOptions' }));
    } else {
      header.appendChild(this.el('a', { href: 'https://accounts.google.com/ServiceLogin?continue=x' }, 'Sign in'));
    }
    body.appendChild(header);
    const main = this.el('main', { class: 'jPCT6-main' });
    main.appendChild(this.el('h1', { class: 'jPCT6' }, 'Your YouTube comments'));
    main.appendChild(this.el('div', { class: 'list', id: 'list' }));
    body.appendChild(main);
    body.appendChild(this.el('div', { role: 'status', 'aria-live': 'polite', id: 'toast' }));
    this.renderMore();
  }

  private live(): FakeYtComment[] {
    return this.comments.filter((c) => !c.deleted).sort((a, b) => b.at.getTime() - a.at.getTime());
  }

  renderMore(): void {
    const list = this.document.getElementById('list')!;
    const live = this.live();
    const next = live.slice(this.rendered, this.rendered + this.pageSize);
    for (const c of next) {
      const label = dayLabel(c.at, this.now);
      let group = [...list.querySelectorAll('.group')].find((g) => g.getAttribute('data-day') === label);
      if (!group) {
        group = this.el('div', { class: 'group', 'data-day': label });
        group.appendChild(this.el('h2', { class: 'rp10kf' }, label));
        list.appendChild(group);
      }
      group.appendChild(this.item(c));
    }
    this.rendered += next.length;
    if (this.rendered >= live.length && !this.document.getElementById('end')) {
      list.appendChild(this.el('div', { id: 'end', class: 'eVSyZd' }, "Looks like you've reached the end"));
    }
  }

  private item(c: FakeYtComment): HTMLElement {
    const root = this.el('div', { class: 'xDtZAf', 'data-x': 'item' });
    const inner = this.el('div', { class: 'uUy2re' });
    inner.appendChild(this.el('div', { class: 'tD5Ng' }, 'YouTube'));
    if (!this.breakStructure) {
      const line = this.el('div', { class: 'QTGV3c' });
      line.appendChild(this.document.createTextNode(c.reply ? 'Replied to ' : 'Commented on '));
      const href = `https://www.youtube.com/watch?v=${c.videoId}${c.lc ? `&lc=${c.lc}` : ''}`;
      line.appendChild(this.el('a', { href, class: 'l8sGWb' }, c.video));
      inner.appendChild(line);
      const text = this.el('div', { class: 'SiEggd' });
      c.text.split('\n').forEach((part, i) => {
        if (i) text.appendChild(this.el('br'));
        text.appendChild(this.document.createTextNode(part));
      });
      inner.appendChild(text);
      const meta = this.el('div', { class: 'H3Q9vf XTnvW' });
      meta.appendChild(this.document.createTextNode(`${timeLabel(c.at)} • `));
      meta.appendChild(this.el('a', { href: 'https://myactivity.google.com/item?x=1' }, 'Details'));
      inner.appendChild(meta);
    }
    root.appendChild(inner);
    const btn = this.el('button', { 'aria-label': `Delete activity item ${c.video}`, class: 'VfPpkd-Bz112c-LgbsSe' });
    btn.appendChild(this.el('span', { 'aria-hidden': 'true' }, 'X'));
    btn.addEventListener('click', () => this.onDelete(c, root));
    root.appendChild(btn);
    return root;
  }

  private onDelete(c: FakeYtComment, root: HTMLElement): void {
    this.clicks++;
    const finish = () =>
      setTimeout(() => {
        if (!this.dropDeletes(c)) c.deleted = true;
        root.remove();
        this.rendered--;
        this.document.getElementById('toast')!.textContent = 'Item deleted';
      }, 10);
    if (this.confirmDialog && !this.dialogShown) {
      this.dialogShown = true;
      const dlg = this.el('div', { role: 'dialog', id: 'dlg' });
      dlg.appendChild(this.el('p', {}, 'Delete this comment? It will also be deleted from YouTube.'));
      const cancel = this.el('button', {}, 'Cancel');
      const ok = this.el('button', {}, 'Delete');
      ok.addEventListener('click', () => {
        dlg.remove();
        finish();
      });
      cancel.addEventListener('click', () => dlg.remove());
      dlg.append(cancel, ok);
      this.document.body.appendChild(dlg);
      return;
    }
    finish();
  }

  /** What the page agent gets as its environment. */
  env() {
    return {
      document: this.document,
      location: { href: this.url },
      isVisible: () => this.visible,
      scrollToBottom: () => {
        setTimeout(() => this.renderMore(), 5);
      },
      pollMs: 5,
    };
  }
}
