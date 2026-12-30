import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { BrowserContext, Page } from 'playwright';

export const EXTENSION_PATH = process.env.BETTERHACKER_UBOL_DIR ?? fileURLToPath(new URL('../.runtime/ubol/', import.meta.url));
export const HOSTS_PATH = fileURLToPath(new URL('../.runtime/1hosts-xtra.txt', import.meta.url));
export const ZOOM_EXTENSION_PATH = fileURLToPath(new URL('../zoom-extension/', import.meta.url));

export function parseHosts(text: string): Set<string> {
  const hosts = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('!')) continue;
    const match = /^\|\|([a-z0-9_-]+(?:\.[a-z0-9_-]+)+)\^$/i.exec(line);
    if (!match) throw new Error(`Unsupported 1Hosts rule: ${line.slice(0, 100)}`);
    hosts.add(match[1].toLowerCase());
  }
  if (!hosts.size) throw new Error('Empty 1Hosts list');
  return hosts;
}

export function blocksHostname(hosts: Set<string>, hostname: string): boolean {
  let host = hostname.toLowerCase().replace(/\.$/, '');
  while (host) {
    if (hosts.has(host)) return true;
    const dot = host.indexOf('.');
    if (dot === -1) break;
    host = host.slice(dot + 1);
  }
  return false;
}

let hostsPromise: Promise<Set<string>> | undefined;
export function loadHosts(): Promise<Set<string>> {
  if (!hostsPromise) {
    hostsPromise = readFile(HOSTS_PATH, 'utf8').then(parseHosts).catch((error) => {
      hostsPromise = undefined;
      throw error;
    });
  }
  return hostsPromise;
}

interface RulesetDetail {
  id: string;
  name: string;
  group?: string;
  enabled?: boolean;
  rules: { total: number };
  css: { generic: number; specific: number };
}

let selectedRulesetsPromise: Promise<RulesetDetail[]> | undefined;
function loadSelectedRulesets(): Promise<RulesetDetail[]> {
  if (!selectedRulesetsPromise) {
    selectedRulesetsPromise = readFile(`${EXTENSION_PATH}/rulesets/ruleset-details.json`, 'utf8')
      .then((raw) => (JSON.parse(raw) as RulesetDetail[]).filter((r) => r.enabled || r.group === 'annoyances'))
      .catch((error) => {
        selectedRulesetsPromise = undefined;
        throw error;
      });
  }
  return selectedRulesetsPromise;
}

export async function configureBlocker(context: BrowserContext) {
  const worker = context.serviceWorkers().find((worker) => worker.url().endsWith('/js/background.js')) ??
    await context.waitForEvent('serviceworker', { timeout: 10_000, predicate: (worker) => worker.url().endsWith('/js/background.js') });
  const selected = await loadSelectedRulesets();
  // Messages from an extension page wait for uBOL's own startup and script registration.
  const options = await context.newPage();
  try {
    await options.goto(`${worker.url().split('/').slice(0, 3).join('/')}/dashboard.html`, { timeout: 10_000 });
    const state = await options.evaluate(async (ids) => {
      const chrome = (globalThis as any).chrome;
      const send = (message: Record<string, unknown>) => chrome.runtime.sendMessage(message);
      await send({ what: 'applyRulesets', enabledRulesets: ids });
      await send({ what: 'setDefaultFilteringMode', level: 3 });
      return {
        id: chrome.runtime.id,
        version: chrome.runtime.getManifest().version,
        mode: await send({ what: 'getDefaultFilteringMode' }),
        enabled: await chrome.declarativeNetRequest.getEnabledRulesets(),
        scripts: await chrome.scripting.getRegisteredContentScripts(),
      };
    }, selected.map(({ id }) => id));
    if (state.mode !== 3 || selected.some(({ id }) => !state.enabled.includes(id)) || !state.scripts.length) {
      throw new Error('uBOL filtering did not initialize');
    }
    return { ...state, rulesets: selected.map((ruleset) => ({ ...ruleset, enabled: state.enabled.includes(ruleset.id) })) };
  } finally {
    await options.close();
  }
}

export async function zoomWorker(context: BrowserContext) {
  return context.serviceWorkers().find((worker) => worker.url().endsWith('/background.js') && !worker.url().endsWith('/js/background.js')) ??
    await context.waitForEvent('serviceworker', { timeout: 5_000, predicate: (worker) => worker.url().endsWith('/background.js') && !worker.url().endsWith('/js/background.js') });
}

export async function setCaptureZoom(context: BrowserContext, page: Page): Promise<void> {
  const worker = await zoomWorker(context);
  await worker.evaluate(async (url) => {
    const chrome = (globalThis as any).chrome;
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((tab: any) => tab.url === url) ??
      tabs.find((tab: any) => tab.active && tab.url && !tab.url.startsWith('chrome-extension://')) ??
      tabs.find((tab: any) => tab.url && !tab.url.startsWith('chrome-extension://'));
    if (!tab) throw new Error('Capture tab not found');
    await chrome.tabs.setZoomSettings(tab.id, { mode: 'automatic', scope: 'per-tab' });
    await chrome.tabs.setZoom(tab.id, 1.1);
    if (Math.abs(await chrome.tabs.getZoom(tab.id) - 1.1) > 0.001) throw new Error('Native zoom did not apply');
  }, page.url());
}
