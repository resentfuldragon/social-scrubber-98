/**
 * Replacement text for scrambling: random, safe-for-work English words,
 * generated locally. No network access; randomness comes from
 * crypto.getRandomValues unless a seeded RNG is supplied (tests).
 */

/**
 * Everyday, neutral words: nature, plants, animals, household objects, food,
 * materials, colours, ideas, simple verbs and adjectives. Deliberately left
 * out: people, bodies, race, religion, politics, violence, drugs, brands, and
 * words with a common rude or slang second meaning. Lowercase ASCII only, so
 * Markdown renders the text unchanged and verification can compare it exactly.
 */
export const SAFE_WORDS: readonly string[] = [
  // Nature, weather and sky
  'forest', 'ocean', 'river', 'meadow', 'valley', 'canyon', 'island', 'harbor', 'glacier', 'desert',
  'prairie', 'lagoon', 'pebble', 'boulder', 'cliff', 'summit', 'ridge', 'marsh', 'brook', 'creek',
  'pond', 'lake', 'shore', 'coast', 'dune', 'reef', 'cove', 'grove', 'orchard', 'garden',
  'field', 'hill', 'mountain', 'plateau', 'horizon', 'sunrise', 'sunset', 'rainbow', 'cloud', 'breeze',
  'thunder', 'drizzle', 'frost', 'snow', 'mist', 'fog', 'dew', 'tide', 'wave', 'moon',
  'star', 'planet', 'comet', 'galaxy', 'orbit', 'meteor', 'nebula', 'canopy', 'autumn', 'winter',
  'summer', 'season', 'puddle', 'stream', 'waterfall', 'geyser', 'ember', 'sunbeam', 'starlight', 'tundra',
  // Plants
  'maple', 'oak', 'birch', 'cedar', 'willow', 'pine', 'spruce', 'aspen', 'elm', 'fern',
  'moss', 'ivy', 'clover', 'daisy', 'tulip', 'lily', 'orchid', 'lilac', 'lotus', 'sage',
  'basil', 'thyme', 'mint', 'parsley', 'bamboo', 'cactus', 'acorn', 'leaf', 'petal', 'blossom',
  'seed', 'sprout', 'branch', 'twig', 'vine', 'reed', 'heather', 'juniper', 'magnolia', 'sequoia',
  'hazel', 'laurel', 'myrtle', 'sunflower', 'dandelion',
  // Animals
  'fish', 'otter', 'heron', 'robin', 'sparrow', 'falcon', 'owl', 'penguin', 'dolphin', 'whale',
  'turtle', 'deer', 'moose', 'panda', 'koala', 'zebra', 'giraffe', 'camel', 'llama', 'alpaca',
  'walrus', 'lobster', 'salmon', 'trout', 'swan', 'duck', 'pelican', 'parrot', 'finch', 'wren',
  'hedgehog', 'squirrel', 'chipmunk', 'lemur', 'gecko', 'frog', 'snail', 'beetle', 'bee', 'ladybug',
  'puffin', 'raccoon', 'bison', 'starling', 'seahorse', 'octopus', 'sardine', 'tadpole', 'pony', 'lamb',
  'kitten', 'puppy', 'dove', 'flamingo', 'tortoise',
  // Household objects
  'chair', 'table', 'lamp', 'rug', 'shelf', 'mirror', 'window', 'curtain', 'pillow', 'blanket',
  'kettle', 'teapot', 'cup', 'mug', 'plate', 'spoon', 'basket', 'bucket', 'ladder', 'candle',
  'clock', 'calendar', 'pencil', 'notebook', 'envelope', 'stamp', 'button', 'zipper', 'ribbon', 'thread',
  'umbrella', 'backpack', 'suitcase', 'bicycle', 'wagon', 'sofa', 'cushion', 'drawer', 'cabinet', 'keyboard',
  'compass', 'lantern', 'teacup', 'saucer', 'napkin', 'apron', 'mitten', 'scarf', 'sweater', 'hat',
  'glove', 'jacket', 'doormat', 'bookcase', 'quilt', 'vase', 'jar', 'bench', 'easel', 'postcard',
  // Food and drink
  'apple', 'pear', 'plum', 'grape', 'lemon', 'lime', 'orange', 'mango', 'apricot', 'carrot',
  'celery', 'potato', 'tomato', 'onion', 'garlic', 'pepper', 'pumpkin', 'broccoli', 'spinach', 'lettuce',
  'cabbage', 'bean', 'lentil', 'rice', 'bread', 'toast', 'butter', 'cheese', 'yogurt', 'honey',
  'waffle', 'pancake', 'biscuit', 'cookie', 'noodle', 'soup', 'salad', 'pasta', 'oatmeal', 'cereal',
  'almond', 'olive', 'ginger', 'cinnamon', 'vanilla', 'cocoa', 'tea', 'coffee', 'juice', 'lemonade',
  'pretzel', 'bagel', 'granola', 'raisin', 'oregano', 'nutmeg', 'barley', 'turnip', 'radish', 'avocado',
  // Materials, colours and stones
  'amber', 'azure', 'teal', 'coral', 'ivory', 'crimson', 'violet', 'indigo', 'silver', 'golden',
  'copper', 'bronze', 'velvet', 'cotton', 'linen', 'wool', 'silk', 'marble', 'granite', 'paper',
  'glass', 'clay', 'timber', 'slate', 'pewter', 'cobalt', 'emerald', 'sapphire', 'topaz', 'jade',
  'pearl', 'quartz', 'crystal', 'chalk', 'canvas', 'denim',
  // Ideas, numbers, music and writing
  'axiom', 'theorem', 'vector', 'matrix', 'prism', 'sphere', 'cube', 'circle', 'square', 'triangle',
  'angle', 'ratio', 'total', 'number', 'digit', 'fraction', 'decimal', 'graph', 'pattern', 'puzzle',
  'riddle', 'signal', 'echo', 'rhythm', 'melody', 'harmony', 'chorus', 'sonnet', 'poem', 'verse',
  'story', 'chapter', 'page', 'letter', 'word', 'syntax', 'grammar', 'logic', 'method', 'theory',
  'sample', 'measure', 'metric', 'scale', 'balance', 'volume', 'motion', 'energy', 'gravity', 'magnet',
  'atom', 'element', 'carbon', 'oxygen', 'helium', 'neon', 'formula', 'equation', 'lattice', 'spiral',
  'helix', 'parallel', 'tangent', 'median', 'integer', 'factor', 'symbol', 'cipher', 'atlas', 'almanac',
  'glossary', 'diagram', 'outline', 'draft', 'essay', 'summary', 'tempo', 'octave', 'sonata', 'ballad',
  'lyric', 'mosaic', 'origami', 'haiku',
  // Simple verbs
  'read', 'write', 'walk', 'swim', 'climb', 'paint', 'draw', 'sing', 'hum', 'whistle',
  'bake', 'cook', 'knit', 'sew', 'fold', 'build', 'carry', 'gather', 'plant', 'wander',
  'travel', 'sail', 'row', 'drift', 'float', 'glide', 'hover', 'jump', 'skip', 'hop',
  'dance', 'laugh', 'smile', 'listen', 'watch', 'look', 'find', 'sort', 'count', 'polish',
  'sweep', 'wash', 'rinse', 'stir', 'pour', 'sip', 'taste', 'wonder', 'ponder', 'imagine',
  'remember', 'explore', 'discover', 'borrow', 'share', 'visit', 'greet', 'rest', 'nap', 'dream',
  'think', 'learn', 'teach', 'study', 'practice', 'organize', 'arrange', 'decorate', 'sketch', 'doodle',
  'hike', 'jog', 'stroll', 'juggle', 'tinker', 'browse',
  // Adjectives
  'bright', 'calm', 'quiet', 'gentle', 'cozy', 'tidy', 'sunny', 'cloudy', 'windy', 'rainy',
  'snowy', 'misty', 'crisp', 'fresh', 'warm', 'cool', 'round', 'flat', 'wide', 'narrow',
  'early', 'late', 'quick', 'slow', 'simple', 'clever', 'curious', 'patient', 'polite', 'humble',
  'lucky', 'merry', 'jolly', 'rapid', 'steady', 'sturdy', 'vivid', 'plain', 'neat', 'fancy',
  'ancient', 'modern', 'rustic', 'tiny', 'hollow', 'silent', 'shiny', 'fuzzy', 'breezy', 'mellow',
  'nimble', 'brisk', 'cheerful', 'frosty', 'leafy', 'sandy',
];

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

export interface RandomWordsOptions {
  /** Target character length (approximate: the text stops after the word that reaches it). */
  length?: number;
  rng?: Rng;
}

function pick(rng: Rng): string {
  return SAFE_WORDS[Math.floor(rng() * SAFE_WORDS.length)] ?? 'maple';
}

/**
 * Random words from {@link SAFE_WORDS}, separated by single spaces, all
 * lowercase and without punctuation (e.g. "maple chair read forest ocean").
 * The same word never appears twice in a row.
 */
export function generateRandomWords(opts: RandomWordsOptions = {}): string {
  const rng = opts.rng ?? cryptoRng;
  const target = Math.max(20, Math.min(opts.length ?? LENGTHS.medium, 5000));
  const words: string[] = [];
  let len = 0;
  while (len < target) {
    let w = pick(rng);
    while (w === words[words.length - 1]) w = pick(rng);
    words.push(w);
    len += w.length + (words.length > 1 ? 1 : 0);
  }
  return words.join(' ');
}

/** Target length for the replacement: the original's length ("match") or a fixed size. */
export function replacementLengthFor(mode: 'match' | 'short' | 'medium' | 'long' | undefined, originalLength: number | null): number {
  if (mode === 'match') return originalLength && originalLength > 0 ? originalLength : LENGTHS.medium;
  return LENGTHS[mode ?? 'medium'];
}
