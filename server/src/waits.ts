// What observe can wait for (its `until`): the checks on what was asked, the
// browser's own form of it (Page.agentSettle's Until), and the words for what
// was waited for and for what was there instead. No browser here: actions.ts
// (observeAfter) sends the wait and reads the page.
import { ToolError } from './cdp.js';
import { clip } from './listing.js';

export type WaitState = 'attached' | 'box' | 'visible' | 'hidden';

// As the tool takes it. With several conditions, any one that is met ends the
// wait; state and frame belong to selector or xpath.
export interface WaitFor {
  text?: string;
  selector?: string;
  xpath?: string;
  state?: WaitState;
  frame?: string;
  gone?: string;
  appeared?: boolean;
  url_changed?: boolean;
  url_contains?: string;
  new_tab?: boolean;
  timeout_ms?: number;
}

export const WAIT_DEFAULT_MS = 10_000;
// An MCP client gives up on a call after 60 s by default; the settle and the
// listing after the wait need some of that.
export const WAIT_MAX_MS = 50_000;

const NOTHING = 'Nothing was waited for:';

// Refused before anything is sent, in words that say what to give instead.
export function checkWait(w: WaitFor): void {
  for (const k of ['text', 'selector', 'xpath', 'gone', 'frame', 'url_contains'] as const) {
    if (w[k] !== undefined && !w[k]!.trim()) throw new ToolError(`${NOTHING} until's ${k} is empty.`);
  }
  if (w.selector !== undefined && w.xpath !== undefined) {
    throw new ToolError(`${NOTHING} give until a selector or an xpath, not both.`);
  }
  const aims = w.selector !== undefined || w.xpath !== undefined;
  if (w.state !== undefined && !aims) throw new ToolError(`${NOTHING} until's state goes with selector or xpath.`);
  if (w.frame !== undefined && !aims) throw new ToolError(`${NOTHING} until's frame goes with selector or xpath.`);
  if (!waitParts(w).length) {
    throw new ToolError(`${NOTHING} until names no condition. Give text, selector, xpath, gone, appeared, url_changed, url_contains or new_tab.`);
  }
}

// Page.agentSettle's Until. The browser takes `hidden` only for one named
// frame, so without a frame it is the page's own document (mainFrameId).
export function untilOf(w: WaitFor, at: { mainFrameId: string; frameId?: string; goneNodeId?: number }): Record<string, unknown> {
  const frameId = at.frameId ?? (w.state === 'hidden' ? at.mainFrameId : undefined);
  return {
    ...(w.text !== undefined ? { text: w.text } : {}),
    ...(w.selector !== undefined ? { selector: w.selector } : {}),
    ...(w.xpath !== undefined ? { xpath: w.xpath } : {}),
    ...(w.state !== undefined ? { state: w.state } : {}),
    ...(frameId !== undefined ? { frameId } : {}),
    ...(at.goneNodeId !== undefined ? { goneAgentNodeId: at.goneNodeId } : {}),
    ...(w.appeared ? { appeared: true } : {}),
    ...(w.url_changed ? { urlChanged: true } : {}),
    ...(w.url_contains !== undefined ? { urlContains: w.url_contains } : {}),
    ...(w.new_tab ? { newTab: true } : {}),
  };
}

const STATE_WORDS: Record<WaitState, string> = {
  attached: 'to be in the document',
  box: 'to have a box',
  visible: 'to be visible',
  hidden: 'to be hidden or gone',
};

export function aimWords(w: WaitFor): string {
  const what = w.selector !== undefined ? `selector ${JSON.stringify(clip(w.selector, 200))}` : `xpath ${JSON.stringify(clip(w.xpath, 200))}`;
  return w.frame !== undefined ? `${what} in frame ${w.frame}` : what;
}

function waitParts(w: WaitFor): string[] {
  const parts: string[] = [];
  if (w.text !== undefined) parts.push(`text ${JSON.stringify(clip(w.text, 200))} to show`);
  if (w.selector !== undefined || w.xpath !== undefined) parts.push(`${aimWords(w)} ${STATE_WORDS[w.state ?? 'visible']}`);
  if (w.gone !== undefined) parts.push(`${w.gone} to go`);
  if (w.appeared) parts.push('something to appear');
  if (w.url_changed) parts.push('the address to change');
  if (w.url_contains !== undefined) parts.push(`the address to contain ${JSON.stringify(clip(w.url_contains, 200))}`);
  if (w.new_tab) parts.push('a new tab');
  return parts;
}

export const waitWords = (w: WaitFor): string => waitParts(w).join(', or ');

// What a wait that ran out reads of the page, for a selector or an xpath: run
// in an isolated world, in the document asked for and the frames in it that
// script can reach.
export interface Found {
  count: number;
  unread: number;
  what?: string;
  why?: string;
}

export function findScript(w: WaitFor): string {
  const query = JSON.stringify(w.selector ?? w.xpath);
  return `(${FIND})(${query}, ${w.xpath !== undefined}, ${w.frame !== undefined || w.state === 'hidden'})`;
}

const FIND = `function (query, isXPath, oneDocument) {
  const docs = [document];
  let unread = 0;
  for (let i = 0; !oneDocument && i < docs.length && i < 50; i++) {
    for (const f of docs[i].querySelectorAll('iframe, frame')) {
      let d = null;
      try { d = f.contentDocument; } catch (e) {}
      if (d) docs.push(d); else unread++;
    }
  }
  let count = 0, first = null;
  for (const d of docs) {
    if (isXPath) {
      const r = d.evaluate(query, d, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      count += r.snapshotLength;
      first = first || r.snapshotItem(0);
    } else {
      const r = d.querySelectorAll(query);
      count += r.length;
      first = first || r[0] || null;
    }
  }
  if (!first) return { count, unread };
  if (first.nodeType !== 1) {
    const kind = { 2: 'the attribute ' + first.nodeName, 3: 'the text', 4: 'the text', 8: 'the comment' }[first.nodeType];
    const value = (first.nodeValue || '').replace(/\\s+/g, ' ').trim();
    const said = ' "' + (value.length > 60 ? value.slice(0, 59) + '\\u2026' : value) + '"';
    return { count, unread, what: kind ? kind + said : 'the document itself', why: 'is in the document, but only an element can be more than attached' };
  }
  const text = (first.getAttribute('aria-label') || first.textContent || '').replace(/\\s+/g, ' ').trim();
  const what = first.tagName.toLowerCase() + (first.id ? '#' + first.id : '') +
    (text ? ' "' + (text.length > 60 ? text.slice(0, 59) + '\\u2026' : text) + '"' : '');
  const s = first.ownerDocument.defaultView.getComputedStyle(first);
  const r = first.getBoundingClientRect();
  let why = 'is visible';
  if (!first.getClientRects().length) why = 'has no box' + (s.display === 'none' ? ' (display: none)' : ' (something around it is not shown)');
  else if (!(r.width > 0 && r.height > 0)) why = 'has an empty box (' + Math.round(r.width) + 'x' + Math.round(r.height) + ')';
  else if (s.visibility !== 'visible') why = 'has visibility: ' + s.visibility;
  else if (Number(s.opacity) === 0) why = 'has opacity 0';
  return { count, unread, what, why };
}`;

export function foundWords(w: WaitFor, f: Found): string {
  const unread = f.unread ? `; ${f.unread} frame(s) of other sites could not be looked into` : '';
  if (!f.count) return `nothing matches the ${w.selector !== undefined ? 'selector' : 'xpath'}${unread}`;
  const thing = w.xpath !== undefined ? 'node' : 'element';
  const which = f.count === 1 ? `one ${thing} matches` : `${f.count} ${thing}s match; the first`;
  return `${which}, ${f.what}, ${f.why ?? 'is in the document'}${unread}`;
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(ms < 9_950 ? 1 : 0)} s`;

// The reply's first line. `instead` is what was there when the wait ran out.
export function metLine(w: WaitFor, ms: number): string {
  return `Waited ${seconds(ms)} for ${waitWords(w)}: it came${waitParts(w).length > 1 ? ' (one of them)' : ''}.`;
}

export function missedLine(w: WaitFor, ms: number, instead: string[]): string {
  return `Waited ${seconds(ms)} for ${waitWords(w)}: it did not come.${instead.length ? ` Instead: ${instead.join('; ')}.` : ''}`;
}
