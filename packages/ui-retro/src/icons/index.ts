import { PALETTE, PIXEL_ART } from './pixel-art.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

export { PALETTE, PIXEL_ART };

export function hasIcon(id: string): boolean {
  return id in PIXEL_ART;
}

/**
 * Render a pixel-art icon as an SVG element made of 1x1 rects (merged into
 * horizontal runs). Scales crisply to any integer size.
 */
export function icon(id: string, size?: number, label?: string): SVGSVGElement {
  const rows = PIXEL_ART[id] ?? PIXEL_ART.document!;
  const h = rows.length;
  const w = rows[0]!.length;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('width', String(size ?? w));
  svg.setAttribute('height', String(Math.round(((size ?? w) * h) / w)));
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('class', 'ss-icon');
  if (label) {
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', label);
  } else {
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
  }
  const paths = new Map<string, string[]>();
  rows.forEach((row, y) => {
    let x = 0;
    while (x < w) {
      const c = row[x]!;
      if (c === '.') {
        x++;
        continue;
      }
      let end = x + 1;
      while (end < w && row[end] === c) end++;
      const list = paths.get(c) ?? [];
      list.push(`M${x} ${y}h${end - x}v1h-${end - x}z`);
      paths.set(c, list);
      x = end;
    }
  });
  for (const [c, d] of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d.join(''));
    p.setAttribute('fill', c === 'k' && id.startsWith('ctl-') ? 'currentColor' : (PALETTE[c] ?? '#000'));
    svg.appendChild(p);
  }
  return svg;
}
