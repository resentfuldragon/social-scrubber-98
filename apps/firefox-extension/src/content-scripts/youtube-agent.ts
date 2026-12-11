/**
 * Content script injected on demand into the YouTube comment history worker
 * window (Google My Activity). Hosts the YouTube page agent.
 */
import { AGENT_PORT_PREFIX, type PortLike, hostAgent } from '@ss98/browser-bridge';
import { createYouTubeAgent } from '@ss98/platform-youtube/agent';

const FLAG = '__ss98YouTubeAgent';
const g = globalThis as unknown as Record<string, boolean | undefined>;

if (!g[FLAG]) {
  g[FLAG] = true;
  const port = browser.runtime.connect({ name: `${AGENT_PORT_PREFIX}youtube` });
  const agent = createYouTubeAgent({
    document,
    location,
    isVisible: () => document.visibilityState === 'visible',
    scrollToBottom: () => {
      // The list may scroll the window or an inner container; nudging the last item into view covers both.
      const buttons = document.querySelectorAll('[aria-label^="Delete activity item"]');
      buttons[buttons.length - 1]?.scrollIntoView({ block: 'end' });
      window.scrollTo(0, document.documentElement.scrollHeight);
    },
  });
  hostAgent(port as unknown as PortLike, agent as never, { platform: 'youtube', url: location.href });
  port.onDisconnect.addListener(() => {
    g[FLAG] = false;
  });
}
