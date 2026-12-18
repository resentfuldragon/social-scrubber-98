/**
 * Local Lorem Ipsum generator used for comment scrambling.
 * No network access; randomness comes from crypto.getRandomValues unless a
 * seeded RNG is supplied (tests).
 */

const WORDS = (
  'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore ' +
  'magna aliqua enim ad minim veniam quis nostrud exercitation ullamco laboris nisi aliquip ex ea commodo ' +
  'consequat duis aute irure in reprehenderit voluptate velit esse cillum fugiat nulla pariatur excepteur sint ' +
  'occaecat cupidatat non proident sunt culpa qui officia deserunt mollit anim id est laborum curabitur pretium ' +
  'tincidunt lacus nunc pulvinar sapien ligula malesuada odio vitae porttitor rhoncus dolor purus luctus ' +
  'venenatis lectus magna fringilla urna pellentesque habitant morbi tristique senectus netus fames ac turpis ' +
  'egestas integer feugiat scelerisque varius vestibulum mattis ullamcorper nibh praesent semper feugiat nibh ' +
  'aenean vel elit scelerisque mauris pharetra viverra accumsan arcu dictum fusce ut placerat orci nulla ' +
  'faucibus vitae aliquet nec gravida neque convallis tellus id interdum velit laoreet'
).split(' ');

export type Rng = () => number;

/** Line added, as its own paragraph, to the end of every scrambled post or comment. */
export const SCRAMBLE_SIGNATURE = 'Scrambled by Social Scrubber 98';

/** Appends {@link SCRAMBLE_SIGNATURE} to replacement text (once, even if the text already ends with it). */
export function withScrambleSignature(text: string): string {
  const base = text.trimEnd();
  if (base.toLowerCase().endsWith(SCRAMBLE_SIGNATURE.toLowerCase())) return base;
  return base ? `${base}\n\n${SCRAMBLE_SIGNATURE}` : SCRAMBLE_SIGNATURE;
}

export const cryptoRng: Rng = () => {
  const a = new Uint32Array(1);
  globalThis.crypto.getRandomValues(a);
  return a[0]! / 0x1_0000_0000;
};

/** Deterministic RNG for tests (mulberry32). */
export function seededRng(seed: number): Rng {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LENGTHS = { short: 60, medium: 200, long: 500 } as const;

export interface LoremOptions {
  /** Target character length (approximate). */
  length?: number;
  rng?: Rng;
}

function pick(rng: Rng): string {
  return WORDS[Math.floor(rng() * WORDS.length)] ?? 'lorem';
}

function sentence(rng: Rng): string {
  const n = 6 + Math.floor(rng() * 10);
  const words: string[] = [];
  for (let i = 0; i < n; i++) words.push(pick(rng));
  if (n > 8 && rng() < 0.4) {
    const at = 3 + Math.floor(rng() * (n - 5));
    words[at] = `${words[at]},`;
  }
  const s = words.join(' ');
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;
}

/**
 * Generate plain-text Lorem Ipsum. Output contains only lowercase/uppercase
 * ASCII letters, spaces, commas and periods so it survives Markdown renderers
 * unchanged, which keeps overwrite verification exact.
 */
export function generateLorem(opts: LoremOptions = {}): string {
  const rng = opts.rng ?? cryptoRng;
  const target = Math.max(20, Math.min(opts.length ?? LENGTHS.medium, 5000));
  const sentences: string[] = [];
  let len = 0;
  while (len < target) {
    const s = sentence(rng);
    sentences.push(s);
    len += s.length + 1;
  }
  return sentences.join(' ');
}

export function loremLengthFor(mode: 'match' | 'short' | 'medium' | 'long' | undefined, originalLength: number | null): number {
  if (mode === 'match') return originalLength && originalLength > 0 ? originalLength : LENGTHS.medium;
  return LENGTHS[mode ?? 'medium'];
}
