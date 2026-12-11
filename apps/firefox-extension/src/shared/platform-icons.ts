/**
 * Maps platform descriptor icon ids to the original pixel-art icons. Platform
 * logos are trademarks, so generic pictures are used instead.
 */
const ICONS: Record<string, string> = { youtube: 'tv', reddit: 'forum', x: 'megaphone', bluesky: 'cloud' };

export function platformIcon(iconId: string): string {
  return ICONS[iconId] ?? iconId;
}
