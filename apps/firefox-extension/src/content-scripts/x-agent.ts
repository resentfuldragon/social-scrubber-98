/**
 * Content script injected on demand into the X worker window (x.com).
 * Hosts the X page agent on a runtime.Port to the background script.
 */
import { AGENT_PORT_PREFIX, type PortLike, hostAgent } from '@ss98/browser-bridge';
import { createXAgent } from '@ss98/platform-x/agent';

const FLAG = '__ss98XAgent';
const g = globalThis as unknown as Record<string, boolean | undefined>;

if (!g[FLAG]) {
  g[FLAG] = true;
  const port = browser.runtime.connect({ name: `${AGENT_PORT_PREFIX}x` });
  const agent = createXAgent({
    document,
    location,
    isVisible: () => document.visibilityState === 'visible',
    // One screen at a time: X removes posts that scroll far out of view.
    scrollStep: () => window.scrollBy(0, Math.round(window.innerHeight * 0.8)),
  });
  hostAgent(port as unknown as PortLike, agent as never, { platform: 'x', url: location.href });
  port.onDisconnect.addListener(() => {
    g[FLAG] = false;
  });
}
