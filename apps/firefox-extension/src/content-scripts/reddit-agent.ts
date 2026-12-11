/**
 * Content script injected on demand into the Reddit worker tab.
 * Hosts the Reddit page agent on a runtime.Port to the background script.
 */
import { AGENT_PORT_PREFIX, type PortLike, hostAgent } from '@ss98/browser-bridge';
import { createRedditAgent } from '@ss98/platform-reddit/agent';

const FLAG = '__ss98RedditAgent';
const g = globalThis as unknown as Record<string, boolean | undefined>;

if (!g[FLAG]) {
  g[FLAG] = true;
  const port = browser.runtime.connect({ name: `${AGENT_PORT_PREFIX}reddit` });
  // Firefox MV3 content-script fetch() is same-origin with the page, so the
  // user's Reddit session cookies are sent and never read by the extension.
  const agent = createRedditAgent({ fetch: (input, init) => fetch(input, init), origin: location.origin });
  hostAgent(port as unknown as PortLike, agent as never, { platform: 'reddit', url: location.href });
  port.onDisconnect.addListener(() => {
    g[FLAG] = false;
  });
}
