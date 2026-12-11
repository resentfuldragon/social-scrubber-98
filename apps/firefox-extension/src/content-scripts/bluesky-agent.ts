/**
 * Content script injected on demand into the Bluesky worker window (bsky.app).
 * Hosts the Bluesky page agent (signed-in account + Delete post buttons).
 */
import { AGENT_PORT_PREFIX, type PortLike, hostAgent } from '@ss98/browser-bridge';
import { createBlueskyAgent } from '@ss98/platform-bluesky/agent';

const FLAG = '__ss98BlueskyAgent';
const g = globalThis as unknown as Record<string, boolean | undefined>;

if (!g[FLAG]) {
  g[FLAG] = true;
  const port = browser.runtime.connect({ name: `${AGENT_PORT_PREFIX}bluesky` });
  const agent = createBlueskyAgent({ document, location, isVisible: () => document.visibilityState === 'visible' });
  hostAgent(port as unknown as PortLike, agent as never, { platform: 'bluesky', url: location.href });
  port.onDisconnect.addListener(() => {
    g[FLAG] = false;
  });
}
