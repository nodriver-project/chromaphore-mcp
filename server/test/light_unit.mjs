// The light answer (after: "none") and what observe can wait for, without a
// browser: a stand-in tab answers the CDP commands and keeps what was asked.
// Checks that a light answer asks for no picture, keeps every fact and does
// not count what it left unsaid as seen, that the other answers still take the
// picture, and the waits: their refusals, the form the browser gets, from when
// they count, a cancel, a dialog or a closed tab under way, and the words of a
// wait met, run out, and one the browser does not know.
// Usage: node test/light_unit.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'light-unit-'));
delete process.env.CLAUDE_CODE_SESSION_ID;
// One bundle, so the classes the code tests with instanceof are one.
await build({
  stdin: {
    contents: "export * as act from './actions.ts'; export * as waits from './waits.ts'; export { Browser, Tab, pageOf } from './browser.ts'; export { CdpError, ToolError } from './cdp.ts';",
    resolveDir: path.resolve(here, '../src'),
    loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: path.join(tmp, 'all.mjs'), logLevel: 'error',
});
const { act, waits, Browser, Tab, CdpError, ToolError } = await import(pathToFileURL(path.join(tmp, 'all.mjs')).href);

let failures = 0;
const check = (ok, what, got) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${ok || got === undefined ? '' : `\n     got: ${got}`}`);
  if (!ok) failures++;
};

const save = { agentNodeId: 1, label: 'a1', role: 'button', name: 'Saved', reads: 'Saved', states: [], interactive: true, inViewport: true };
const snapshot = (p, more = {}) => ({
  url: 'http://x/', title: 'X', documentId: 'D1', listingId: p.since ? 'L2' : 'L1',
  viewport: { width: 800, height: 600, scrollX: 0, scrollY: 0 }, elements: [save], layers: [], regions: [], heard: [], unansweredFrames: 0,
  ...(p.includeScreenshot === false ? {} : { screenshot: 'aW1n' }),
  ...(p.since ? { baseline: true, delta: { added: [{ agentNodeId: 1, why: 'new' }], removed: [], changed: [], reordered: [], focus: { label: 'a1' }, scroll: { x: 0, y: 40 }, layersOpened: [], layersClosed: [] } } : {}),
  ...more,
});
// A tab over a stand-in browser. `answers` replaces a command's answer.
function tabWith(answers = {}) {
  const sent = [];
  const conn = {
    on() {},
    async send(method, params, session) {
      sent.push({ method, params, session });
      const a = answers[method];
      if (a) return typeof a === 'function' ? a(params, session) : a;
      if (method === 'Page.captureAgentSnapshot') return snapshot(params);
      if (method === 'Page.agentSettle') return { settle: { settled: true, afterMs: 1, stillChanging: [], shownChange: 0 }, ...(params.until ? { untilSeen: true, untilAfterMs: 5 } : {}) };
      if (method === 'Page.agentNodesAlive') return { documentId: 'D1', nodes: [{ ...save, state: 'alive', placement: 'view' }] };
      if (method === 'Page.resolveAgentNode') return { found: true, backendNodeId: 9, localRootFrameId: 'T' };
      if (method === 'Page.agentCanvasText') return { canvases: [], framesLeftOut: [], runsCut: 0, fillsCut: 0 };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      return {};
    },
  };
  const browser = new Browser(conn, 1, 'p', false, true, 'd');
  const tab = new Tab(browser, browser.tabIdFor('T'), 'T', 'S');
  browser.tabs.set('T', tab);
  return { tab, sent, last: (m) => sent.filter((s) => s.method === m).at(-1)?.params };
}
const refusal = async (fn) => {
  try { await fn(); return null; } catch (e) { return e instanceof ToolError ? e.message : `not a ToolError: ${e.stack}`; }
};

// --- after: "none" -------------------------------------------------------
{
  const { tab, last } = tabWith();
  await act.observe(tab);
  check(last('Page.captureAgentSnapshot').includeScreenshot !== false, 'observe takes the picture');
  const none = await act.afterAction(tab, ['Did it.'], { actionId: 7 }, 'none');
  const p = last('Page.captureAgentSnapshot');
  check(p.includeScreenshot === false && p.format === undefined, 'after "none" asks for no picture', JSON.stringify(p));
  check(p.since === 'L1' && last('Page.agentSettle').armId === 7, 'and still settles on the action and compares with the last listing');
  check(/^Did it\.\n\n1 element change\(s\) not listed .*\nFocus on [a-z]+1\nScrolled to 0,40$/.test(none), 'its answer counts the changes and says the focus by id and the scroll, with no snapshot_id', none);
  for (const mode of ['changes', 'full']) {
    const text = await act.afterAction(tab, ['Did it.'], { actionId: 8 }, mode);
    check(last('Page.captureAgentSnapshot').includeScreenshot !== false && /snapshot_id s\d+/.test(text), `after "${mode}" takes the picture`);
  }
  await act.navigate(tab, { url: 'http://x/2', after: 'none' });
  check(last('Page.captureAgentSnapshot').includeScreenshot === false, 'navigate with after "none" asks for no picture');
}
{
  // A document that changed during the capture, and an observe's options that
  // do not carry over: both take a second snapshot, without a picture too.
  let n = 0;
  const { tab, sent } = tabWith({
    'Page.captureAgentSnapshot': (p) => {
      if (p.since && !n++) throw new CdpError('Page.captureAgentSnapshot', -32000, 'the page changed document during the capture');
      return snapshot(p);
    },
  });
  await act.observe(tab);
  sent.length = 0;
  await act.afterAction(tab, [], { actionId: 1 }, 'none');
  await act.observe(tab, 'full');
  const from = sent.length;
  tab.listing = tab.counted = null;
  await act.afterAction(tab, [], { actionId: 2 }, 'none');
  const shots = [...sent.slice(0, 5), ...sent.slice(from)].filter((s) => s.method === 'Page.captureAgentSnapshot' && s.params.offscreenMode !== 'full');
  check(shots.length >= 3 && shots.every((s) => s.params.includeScreenshot === false), 'a second snapshot of a light answer has no picture either', JSON.stringify(shots.map((s) => s.params)));
}

// --- the waits' own rules -------------------------------------------------
const refused = (w) => { try { waits.checkWait(w); return null; } catch (e) { return e.message; } };
check(/names no condition/.test(refused({ timeout_ms: 5 })), 'a wait for nothing is refused');
check(/names no condition/.test(refused({ new_tab: false })), 'a condition given as false is none');
check(/not both/.test(refused({ selector: 'a', xpath: '//a' })), 'a selector with an xpath is refused');
check(/state goes with/.test(refused({ text: 'x', state: 'box' })), 'a state without a selector is refused');
check(/frame goes with/.test(refused({ text: 'x', frame: 'a2' })), 'a frame without a selector is refused');
check(/text is empty/.test(refused({ text: ' ' })), 'an empty text is refused');
check(refused({ xpath: '//a', state: 'attached', frame: 'a2' }) === null, 'an xpath with a state and a frame is taken');
const u = (w, at = {}) => JSON.stringify(waits.untilOf(w, { mainFrameId: 'T', ...at }));
check(u({ selector: '#a', state: 'hidden' }) === '{"selector":"#a","state":"hidden","frameId":"T"}', "hidden without a frame is the page's own document");
check(u({ xpath: '//a', state: 'box', frame: 'a2' }, { frameId: 'F' }) === '{"xpath":"//a","state":"box","frameId":"F"}', 'an xpath, a state and a frame reach the browser');
check(
  u({ text: 'x', gone: 'a1', appeared: true, url_changed: true, url_contains: '/y', new_tab: true }, { goneNodeId: 4 }) ===
    '{"text":"x","goneAgentNodeId":4,"appeared":true,"urlChanged":true,"urlContains":"/y","newTab":true}',
  'the other conditions reach the browser by its names',
);
check(waits.waitWords({ xpath: '//a', state: 'attached', frame: 'a2', new_tab: true }) === 'xpath "//a" in frame a2 to be in the document, or a new tab', 'the words name every condition');
check(waits.foundWords({ selector: '#a' }, { count: 0, unread: 1 }) === 'nothing matches the selector; 1 frame(s) of other sites could not be looked into', 'no match is said, and what was not read');

// --- observe with until ---------------------------------------------------
{
  const { tab, last } = tabWith();
  await act.afterAction(tab, [], { actionId: 7 }, 'none');
  const r = await act.observeAfter(tab, { url_contains: '/done', timeout_ms: 2000 });
  const p = last('Page.agentSettle');
  check(p.armId !== 7 && p.timeoutMs > 1900 && p.timeoutMs <= 2000 && p.until.urlContains === '/done', "the wait counts from now, not from an arm an answer has been given for", JSON.stringify(p));
  check(!r.isError && /^Waited 0\.0 s for the address to contain "\/done": it came\.\n\nTab t1 /.test(r.text), 'a wait met says so above the listing', r.text);
}
{
  const { tab } = tabWith({
    'Page.agentSettle': (p) => ({ settle: { settled: true, afterMs: 0 }, ...(p.until ? { untilSeen: false } : {}) }),
    'Runtime.evaluate': { result: { value: { count: 2, unread: 0, what: 'button#pay "Pay"', why: 'has no box (display: none)' } } },
  });
  const r = await act.observeAfter(tab, { selector: '#pay' });
  check(
    r.isError && r.text.startsWith('Waited 0.0 s for selector "#pay" to be visible: it did not come. Instead: 2 elements match; the first, button#pay "Pay", has no box (display: none).\n\nTab t1 '),
    'a wait that runs out is an error: what was waited for, what was there, the listing',
    r.text,
  );
}
// A stand-in page with an address, which it tells as the browser does: by an
// event, before the next answer. It never meets a wait by itself, and lets one
// run out after 300 ms.
function placeWith(answers = {}) {
  let address = 'http://x/';
  const t = tabWith({
    'Page.agentSettle': async (p) => {
      if (p.until) await new Promise((r) => setTimeout(r, 300));
      return { settle: { settled: true, afterMs: 0 }, ...(p.until ? { untilSeen: false } : {}) };
    },
    'Page.captureAgentSnapshot': (p) => snapshot(p, { url: address }),
    'Page.getNavigationHistory': () => ({ currentIndex: 0, entries: [{ url: address }] }),
    ...answers,
  });
  const event = (method, params) => t.tab.browser.onEvent({ method, params });
  const info = (url) => ({ targetInfo: { targetId: 'T', type: 'page', url, title: '' } });
  event('Target.targetCreated', info(address));
  return {
    ...t,
    go: (url) => event('Target.targetInfoChanged', info((address = url))),
    opens: (n) => event('Target.targetCreated', { targetInfo: { targetId: `P${n}`, type: 'page', url: `http://pop/${n}`, title: '', openerId: 'T' } }),
    wait: async (w) => {
      const began = Date.now();
      const { isError, text } = await act.observeAfter(t.tab, w);
      return { came: !isError, ms: Date.now() - began, text };
    },
  };
}
{
  // What an answer told never meets a wait after it; what it did not, does.
  let onEval = () => {};
  const p = placeWith({ 'Runtime.evaluate': () => (onEval(), { result: { type: 'undefined' } }) });
  p.go('http://x/2');
  await act.navigate(p.tab, { url: 'http://x/2', after: 'none' });
  check(!(await p.wait({ url_changed: true })).came, "a navigation's own address does not meet a wait after it");
  p.go('http://x/3');
  await act.evaluate(p.tab, 'x');
  let w = await p.wait({ url_changed: true });
  check(w.came && w.ms < 200, 'an address that changed after the last answer does, an eval_js between or not', `${w.text} (${w.ms} ms)`);
  check(!(await p.wait({ url_changed: true })).came, 'and not once more for the next wait');
  onEval = () => p.go('http://x/4');
  await act.evaluate(p.tab, 'x');
  check((await p.wait({ url_changed: true })).came, 'one eval_js set does too: its answer told only a value');
  p.go('http://x/5');
  await act.navigate(p.tab, { action: 'back' });
  w = await p.wait({ url_changed: true });
  check(w.came, 'a navigate that went nowhere told nothing', w.text);
  p.go('http://x/6');
  p.go('http://x/5');
  check(!(await p.wait({ url_changed: true })).came, 'an address that came back to the one told has not changed');
}
{
  const p = placeWith();
  await act.observe(p.tab);
  // A tab the page opens while the answer is being made is in it, once.
  p.tab.browser.conn.send = ((send) => async (m, q) => {
    if (m === 'Page.agentSettle' && !q.until && q.armId === 1) p.opens(1);
    return send(m, q);
  })(p.tab.browser.conn.send);
  const text = await act.afterAction(p.tab, ['Clicked a1.'], { actionId: 1, events: [{ kind: 'newTab', url: 'http://pop/1', targetId: 'P1' }] }, 'none');
  check((text.match(/new tab opened/gi) ?? []).length === 1 && /A new tab opened: t2, for http:\/\/pop\/1\./.test(text), 'a tab that opens while the page settles is told, once', text);
  check(!(await p.wait({ new_tab: true })).came, 'and then does not meet a wait after it');
  p.opens(2);
  const w = await p.wait({ new_tab: true });
  check(w.came && w.ms < 200 && /A new tab opened: t3/.test(w.text), 'one that opened after the answer does, and is told', w.text);
  check(!(await p.wait({ new_tab: true })).came, 'once');
  // One that opens after the lines were written, while the canvas is read.
  p.tab.browser.modern = true;
  p.tab.canvas = { letters: p.tab.letters, lines: ['x'] };
  p.tab.browser.conn.send = ((send) => async (m, q) => {
    if (m === 'Page.agentCanvasText') p.opens(3);
    return send(m, q);
  })(p.tab.browser.conn.send);
  const before = await act.afterAction(p.tab, [], { actionId: 2 }, 'none');
  p.tab.browser.modern = false;
  check(!/t4/.test(before) && (await p.wait({ new_tab: true })).came, 'one too late for its answer is still untold, and meets the wait', before);
}
{
  // The page changes its address right as the wait reaches the browser: after
  // anything read before it, and before the browser counts.
  let first = true;
  const p = placeWith({});
  await act.observe(p.tab);
  p.tab.browser.conn.send = ((send) => (m, q) => {
    if (first && (m === 'Page.agentSettleArm' || (m === 'Page.agentSettle' && q.until))) {
      first = false;
      p.go('http://x/just');
    }
    return send(m, q);
  })(p.tab.browser.conn.send);
  const w = await p.wait({ url_changed: true });
  check(w.came && w.ms < 200, 'an address that changes between comparing and arming is seen at once', `${w.text.split('\n')[0]} (${w.ms} ms)`);
}
{
  // The page's address as a snapshot knows it, before the browser's event.
  const p = placeWith();
  let known = null;
  p.tab.browser.conn.send = ((send) => async (m, q, x) => {
    const a = await send(m, q, x);
    return m === 'Page.captureAgentSnapshot' && known ? { ...a, url: known } : a;
  })(p.tab.browser.conn.send);
  await act.observe(p.tab);
  known = 'http://x/b';
  await act.observe(p.tab);
  known = null;
  p.go('http://x/b');
  check(!(await p.wait({ url_changed: true })).came, 'the late event for an address an answer has told already is no change');
  p.go('http://x/');
  check((await p.wait({ url_changed: true })).came, 'the way back to the address before is one');
  p.go('http://x/b');
  await act.observe(p.tab);
  known = 'http://x/';
  await act.observe(p.tab);
  known = null;
  p.go('http://x/');
  check(!(await p.wait({ url_changed: true })).came, 'a way back an answer told ahead of its event is told');
}
{
  // An answer whose capture began earlier comes after a newer one.
  let release;
  let hold = true;
  const p = placeWith({ 'Page.captureAgentSnapshot': (q) => (hold ? ((hold = false), new Promise((r) => (release = () => r(snapshot(q))))) : snapshot(q, { url: 'http://x/b' })) });
  const older = act.observe(p.tab);
  await new Promise((r) => setTimeout(r, 5));
  p.go('http://x/b');
  await act.observe(p.tab);
  release();
  await older;
  check(!(await p.wait({ url_changed: true })).came, 'an older answer that comes late takes nothing back');
}
{
  // A tab attached before the browser has said where it is.
  const { tab } = tabWith({ 'Page.agentSettle': (p) => ({ settle: { settled: true, afterMs: 0 }, ...(p.until ? { untilSeen: false } : {}) }), 'Page.captureAgentSnapshot': (p) => snapshot(p, { url: 'http://x/n' }) });
  const fresh = new Tab(tab.browser, 't9', 'N', 'S9');
  let r = await act.observeAfter(fresh, { url_changed: true });
  check(r.isError && /Instead: the address is not known yet\./.test(r.text), 'a fresh tab whose address is not known yet says so', r.text);
  const other = new Tab(tab.browser, 't8', 'M', 'S8', '');
  tab.browser.tabs.set('M', other);
  tab.browser.onEvent({ method: 'Target.targetInfoChanged', params: { targetInfo: { targetId: 'M', type: 'page', url: 'http://x/first', title: '' } } });
  r = await act.observeAfter(other, { url_changed: true });
  check(r.isError, "and its first address is not a change", r.text);
}
{
  // An opened tab that has closed again: told in that order.
  const p = placeWith();
  await act.observe(p.tab);
  p.opens(1);
  p.tab.browser.onEvent({ method: 'Target.targetDestroyed', params: { targetId: 'P1' } });
  const text = await act.afterAction(p.tab, [], { actionId: 1 }, 'none');
  check(/A new tab opened: (t\d+), for http:\/\/pop\/1\.\nTab \1 closed\./.test(text), 'a tab that opened and closed is told as opened first', text);
}
// A stand-in browser with one arm for the page, whichever session made it, and
// waits that last until they are met, their session ends or it arms again.
function armsWith(more = {}) {
  let arms = 0, sessions = 0;
  const waiting = new Map();
  const end = (session) => (waiting.get(session)?.(), waiting.delete(session));
  const t = tabWith({
    'Target.attachToTarget': () => ({ sessionId: `W${++sessions}` }),
    'Target.detachFromTarget': (p) => (end(p.sessionId), {}),
    'Page.agentSettleArm': (p, session) => (end(session), { armId: ++arms }),
    'Page.agentSettle': (p, session) =>
      p.until ? new Promise((r) => waiting.set(session, () => r({ settle: { settled: false, afterMs: 9 }, untilSeen: false }))) : { settle: { settled: true, afterMs: 0 } },
    ...more,
  });
  return { ...t, waiting, armed: () => arms };
}
const soon = (ms = 20) => new Promise((r) => setTimeout(r, ms));
{
  const t = armsWith();
  const stop = new AbortController();
  const wait = refusal(() => act.observeAfter(t.tab, { text: 'x' }, { signal: stop.signal }));
  await soon();
  const during = t.waiting.size;
  const arms = t.armed();
  stop.abort();
  await wait;
  await soon();
  check(during === 1 && t.waiting.size === 0, 'a cancelled wait ends in the browser too', `${during} then ${t.waiting.size} under way`);
  check(t.armed() === arms, "and ends without an arm that could displace the next action's");
}
{
  let armed;
  const t = armsWith({ 'Page.agentSettleArm': () => new Promise((r) => (armed = () => r({ armId: 1 }))) });
  const stop = new AbortController();
  const wait = refusal(() => act.observeAfter(t.tab, { text: 'x' }, { signal: stop.signal }));
  await soon();
  stop.abort();
  armed();
  await wait;
  await soon();
  check(!t.sent.some((x) => x.params.until), 'a wait cancelled while it arms never starts');
}
{
  const t = armsWith();
  const wait = act.observeAfter(t.tab, { text: 'x' });
  await soon();
  t.tab.dialogOpened({ type: 'alert', message: 'Hi' });
  await wait;
  await soon();
  check(t.waiting.size === 0, 'a wait a dialog stopped ends in the browser too');
}
{
  // Another call's arm blinds a wait: the browser says so when it runs out,
  // and it is looked once more, not again and again.
  for (const comes of [true, false]) {
    let asked = 0;
    const blind = { settle: { settled: false, afterMs: 9, stillChanging: [{ kind: 'lifecycle', what: 'not the current arm' }] }, untilSeen: false };
    const t = tabWith({ 'Page.agentSettle': (p) => (p.until ? (++asked === 2 && comes ? { settle: { settled: true, afterMs: 0 }, untilSeen: true } : blind) : { settle: { settled: true, afterMs: 0 } }) });
    const r = await act.observeAfter(t.tab, { text: 'x' });
    check(asked === 2 && r.isError === !comes, `a wait another call's arm blinded looks once more (${comes ? 'it had come' : 'it had not'})`, `${asked}: ${r.text.split('\n')[0]}`);
  }
}
// Cancelled while the canvas is read, the last thing before the answer.
for (const [what, call] of [['a wait', (t, signal) => act.observeAfter(t, { text: 'x' }, { signal })], ['an observe', (t, signal) => act.observe(t, undefined, undefined, signal)]]) {
  let release = null;
  const p = placeWith({
    'Page.agentSettle': (q) => ({ settle: { settled: true, afterMs: 0 }, ...(q.until ? { untilSeen: q.until.text === 'x' } : {}) }),
    'Page.agentCanvasText': () => new Promise((r) => (release = () => r({ canvases: [], framesLeftOut: [], runsCut: 0, fillsCut: 0 }))),
  });
  await act.observe(p.tab);
  p.tab.browser.modern = true;
  p.opens(1);
  p.go('http://x/new');
  const stop = new AbortController();
  const cancelled = refusal(() => call(p.tab, stop.signal));
  await soon();
  stop.abort();
  release?.();
  await cancelled;
  await soon();
  p.tab.browser.modern = false;
  const w = await p.wait({ url_changed: true });
  check(w.came && /A new tab opened/.test(w.text), `what ${what} cancelled at its very end did not tell comes with the next answer`, w.text);
}
{
  // Cancelled: nothing more is asked of the page, and the listing the next
  // call compares with stays.
  const { tab, sent } = tabWith({ 'Page.agentSettle': (p) => (p.until ? new Promise((r) => setTimeout(() => r({ settle: { settled: false, afterMs: 9 }, untilSeen: false }), 40)) : { settle: { settled: true, afterMs: 0 } }) });
  await act.observe(tab);
  const before = JSON.stringify([tab.listing, tab.counted]);
  sent.length = 0;
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 10);
  const t = Date.now();
  const why = await refusal(() => act.observeAfter(tab, { text: 'x' }, { signal: stop.signal }));
  const ms = Date.now() - t;
  await new Promise((r) => setTimeout(r, 80));
  check(/cancelled/.test(why ?? '') && ms < 35, 'a cancelled wait ends at once', `${why} (${ms} ms)`);
  check(!sent.some((x) => x.method === 'Page.captureAgentSnapshot') && before === JSON.stringify([tab.listing, tab.counted]), 'and lists nothing under the next call');
}
check(waits.WAIT_MAX_MS === 50_000, 'a wait ends before the 60 s after which a client gives up');
// A dialog while a wait that was met settles, or while the page is listed.
for (const [what, method, wait] of [['settles', 'Page.agentSettle', true], ['is listed', 'Page.captureAgentSnapshot', true], ['is listed for a plain observe', 'Page.captureAgentSnapshot', false]]) {
  let on = false;
  const t = tabWith({
    'Page.agentNodesAlive': { documentId: 'D1', nodes: [{ ...save, state: 'gone' }] },
    [method]: (p) => {
      if (!on) return method === 'Page.agentSettle' ? { settle: { settled: true, afterMs: 0 } } : snapshot(p);
      setTimeout(() => t.tab.dialogOpened({ type: 'alert', message: 'Hi' }), 5);
      return new Promise(() => {});
    },
  });
  await act.observe(t.tab);
  on = true;
  const hung = new Promise((r) => setTimeout(() => r({ text: 'no answer' }), 500));
  const r = await Promise.race([wait ? act.observeAfter(t.tab, { gone: `${t.tab.letters}1` }) : act.observe(t.tab).then((text) => ({ text })), hung]);
  check(/A alert dialog opened: "Hi"/.test(r.text), `a dialog that opens while the page ${what} is told`, r.text);
}
// A tab that closes itself: the browser never answers what was under way.
for (const [what, call] of [
  ['a light action', (t) => act.afterAction(t, ['Clicked a1.'], { actionId: 1 }, 'none')],
  ['a wait', async (t) => (await act.observeAfter(t, { text: 'x' })).text],
]) {
  for (const answer of ['no answer', 'refused']) {
    const t = tabWith({
      'Page.agentSettle': () => {
        setTimeout(() => t.tab.browser.onEvent({ method: 'Target.targetDestroyed', params: { targetId: 'T' } }), 10);
        if (answer === 'refused') throw new CdpError('Page.agentSettle', -32001, 'Session with given id not found.');
        return new Promise(() => {});
      },
    });
    t.tab.browser.onEvent({ method: 'Target.targetCreated', params: { targetInfo: { targetId: 'T', type: 'page', url: '', title: '' } } });
    const text = await Promise.race([call(t.tab).catch((e) => `threw: ${e.message}`), new Promise((r) => setTimeout(() => r('hung'), 500))]);
    check(text === `${what === 'a wait' ? 'Stopped waiting for text "x" to show.' : 'Clicked a1.'}\nTab t1 closed.`, `${what} whose tab closes itself (${answer}) says what was done and that`, text);
  }
}
{
  // A key that closes its own tab: the browser never answers the key.
  const t = tabWith({ 'Input.dispatchKeyChord': () => (setTimeout(() => t.tab.browser.onEvent({ method: 'Target.targetDestroyed', params: { targetId: 'T' } }), 5), new Promise(() => {})) });
  t.tab.browser.onEvent({ method: 'Target.targetCreated', params: { targetInfo: { targetId: 'T', type: 'page', url: '', title: '' } } });
  const text = await Promise.race([act.press(t.tab, 'Enter', 3, { after: 'none' }), new Promise((r) => setTimeout(() => r('hung'), 500))]);
  check(text === 'Pressed Enter (the tab closed before the browser confirmed it).\nTab t1 closed.', 'a press that closes its own tab is told', text);
}
for (const [what, method, call, said] of [
  ['type with submit', 'Input.dispatchKeyChord', (t) => act.type(t, { text: 'ab', submit: true, after: 'none' }), 'Typed 2 character(s).\nPressed Enter (the tab closed before the browser confirmed it).\nTab t1 closed.'],
  ['an answered dialog', 'Page.handleJavaScriptDialog', (t) => (t.dialogOpened({ type: 'confirm', message: 'Leave?' }), act.answerDialog(t, true)), 'Accepted the confirm dialog "Leave?" (the tab closed before the browser confirmed it).\nTab t1 closed.'],
]) {
  const t = tabWith({ [method]: () => (setTimeout(() => t.tab.browser.onEvent({ method: 'Target.targetDestroyed', params: { targetId: 'T' } }), 5), new Promise(() => {})) });
  t.tab.browser.onEvent({ method: 'Target.targetCreated', params: { targetInfo: { targetId: 'T', type: 'page', url: '', title: '' } } });
  const text = await Promise.race([call(t.tab).catch((e) => `threw: ${e.message}`), new Promise((r) => setTimeout(() => r('hung'), 500))]);
  check(text === said, `${what} that closes the tab says so`, text);
}
{
  // A light answer tells no names: what it captured does not count as seen.
  let name = 'Save', placeholder = 'Type here', n = 0;
  const box = () => ({ agentNodeId: 2, label: 'a2', role: 'textbox', name: 'Search', reads: `${placeholder}\nSearch`, states: [], interactive: true, inViewport: true });
  const now = () => ({ ...save, name, reads: name });
  const { tab, last } = tabWith({
    'Page.captureAgentSnapshot': (p) => snapshot(p, { elements: [now(), box()], listingId: `L${++n}` }),
    'Page.agentNodesAlive': (p) => ({ documentId: 'D1', nodes: [{ ...(p.labels[0] === 'a1' ? now() : box()), state: 'alive', placement: 'view' }] }),
  });
  await act.observe(tab);
  const id = (k) => `${tab.letters}${k}`;
  name = 'Delete account';
  placeholder = 'Something else';
  await act.afterAction(tab, [], { actionId: 1 }, 'none');
  await act.afterAction(tab, [], { actionId: 2 }, 'none');
  check(last('Page.captureAgentSnapshot').since === 'L2', 'a light answer counts from the one before it');
  const why = await refusal(() => act.resolve(tab, id(1)));
  check(/was button "Save" when you saw it; it now reads "Delete account"/.test(why ?? ''), 'a name that changed under a light answer is refused as not seen', why);
  check((await refusal(() => act.resolve(tab, id(1)))) === null, 'and taken once it has been told');
  check((await refusal(() => act.resolve(tab, id(2)))) === null, 'a field with the same name and another placeholder is taken');
  await act.afterAction(tab, [], { actionId: 3 }, 'changes');
  check(last('Page.captureAgentSnapshot').since === 'L1', 'after "changes" reports from the last listing that was printed');
}
// What an element is called decides whether it is still the one that was seen,
// not what else it reads as. A reading is its aria-label, the texts that label
// it, its title, placeholder and value, joined by "; ", then a newline and its
// text (as release 2.1.0 gives them).
for (const [what, name, was, now, refusedAs] of [
  ["Wikipedia's search box, its access key changed", 'Search Wikipedia', 'Search Wikipedia; Search Wikipedia [f]; Search Wikipedia\n', 'Search Wikipedia; Search Wikipedia [alt-f]; Search Wikipedia\n', null],
  ['a changed placeholder', 'Search', 'Search; Type here\n', 'Search; Something else\n', null],
  ['a tooltip that came', 'Save', '\nSave', 'Saves the draft\nSave', null],
  ['a tooltip that said the same and now more', 'Save', 'Save\nSave', 'Save (Ctrl+S)\nSave', null],
  ['a name put together from two labels, its tooltip changed', 'Card number', 'Card; number; Tip\n', 'Card; number; Other tip\n', null],
  ['a count', 'Inbox (3)', '\nInbox (3)', '\nInbox (4)', null],
  ['a first count', 'Inbox', '\nInbox', '\nInbox (1)', null],
  ['a reading gone empty (a spinner)', 'Save', '\nSave', '\n', null],
  ['an unnamed text whose tooltip changed', undefined, 'Tip\nSome words', 'Other tip\nSome words', null],
  ['another text', 'Save', '\nSave', '\nDelete account', 'Delete account'],
  ['another text under the same tooltip', 'Save', 'Shortcut: S\nSave', 'Shortcut: S\nDelete account', 'Delete account'],
  ['another aria-label over a tooltip with the old name', 'Save', 'Save; Save\n', 'Delete account; Save\n', 'Delete account'],
  ['more words after the name', 'Save', '\nSave', '\nSave and delete everything', 'Save and delete everything'],
  ['more words in an aria-label', 'Save', 'Save\nx', 'Save and delete everything\nx', 'Save and delete everything'],
  ['fewer words', 'Delete draft', '\nDelete draft', '\nDelete', 'Delete'],
  ['another amount', 'Pay $10', '\nPay $10', '\nPay $1000', 'Pay $1000'],
  ['another row of a list', 'Item 1', '\nItem 1', '\nItem 2', 'Item 2'],
]) {
  let reads = was;
  const { tab } = tabWith({
    'Page.captureAgentSnapshot': (p) => snapshot(p, { elements: [{ ...save, name, reads: was }] }),
    'Page.agentNodesAlive': () => ({ documentId: 'D1', nodes: [{ ...save, name, reads, state: 'alive', placement: 'view' }] }),
  });
  await act.observe(tab);
  reads = now;
  const why = await refusal(() => act.resolve(tab, `${tab.letters}1`));
  check(refusedAs === null ? why === null : (why ?? '').includes(`was button "${name}" when you saw it; it now reads "${refusedAs}".`), `${what}: ${refusedAs === null ? 'the same element' : 'refused'}`, why);
  if (refusedAs !== null) {
    check(/The same call with this id now acts on it as it is; if the page has moved on, call observe instead\.$/.test(why ?? ''), '  and told what to do', why);
    check((await refusal(() => act.resolve(tab, `${tab.letters}1`))) === null, '  and the same call then acts on it');
  }
}
{
  // A light answer tells the new name of the element it acted on, and of no
  // other: that one counts as seen.
  let clicks = 0;
  const names = [
    () => `Clicked ${clicks} time${clicks === 1 ? '' : 's'}`,
    () => (clicks ? 'Copied!' : 'Copy page'),
    () => (clicks ? 'Delete account' : 'Save'),
    () => (clicks ? 'Destroy all' : 'Keep'),
    () => 'Same',
  ];
  const now = (i) => ({ ...save, agentNodeId: i + 1, label: `a${i + 1}`, name: names[i](), reads: `\n${names[i]()}` });
  const start = async () => {
    clicks = 0;
    const { tab } = tabWith({
      'Page.captureAgentSnapshot': (p) => snapshot(p, { elements: names.map((_, i) => now(i)) }),
      'Page.agentNodesAlive': (p) => ({ documentId: 'D1', nodes: p.labels.map((l) => ({ ...now(Number(l.slice(1)) - 1), state: 'alive', placement: 'view' })) }),
      'Input.revealElement': { outcome: 'shown' },
      'Input.moveTo': () => (clicks++, { outcome: 'clicked', actionOutcome: { actionId: clicks } }),
    });
    await act.observe(tab);
    const click = (n, after = 'none') => act.click(tab, `${tab.letters}${n}`, { after }).catch((e) => `REFUSED ${e.message}`);
    return { tab, click, id: (n) => `${tab.letters}${n}` };
  };
  let t = await start();
  for (const n of [1, 2, 3]) {
    const text = await t.click(1);
    check(text.startsWith(`Clicked ${t.id(1)}.\n${t.id(1)} now reads "Clicked ${n} time${n === 1 ? '' : 's'}".\n\n`), `click ${n} on a counter goes through and tells its new name`, text);
  }
  t = await start();
  let text = await t.click(2);
  check(text.includes(`\n${t.id(2)} now reads "Copied!".\n`), 'a button that says Copied! is told', text);
  t = await start();
  text = await t.click(3);
  check(text.includes(`\n${t.id(3)} now reads "Delete account".\n`) && !/Destroy all|Copied/.test(text), 'Save that became Delete account by its own click is told, and nothing of the others', text);
  check(!/^REFUSED/.test(await t.click(3)), 'and the next click on it goes through');
  text = await t.click(4);
  check(/^REFUSED .*was button "Keep" when you saw it; it now reads "Destroy all"/.test(text), 'another button that click renamed stays unseen and is refused', text);
  t = await start();
  text = await t.click(5);
  check(!/now reads/.test(text), 'a name that stayed is not told', text);
}
{
  // The same for a listing cut for its length: what it left out is not seen.
  let renamed = false;
  const many = () => Array.from({ length: 700 }, (_, i) => ({ ...save, agentNodeId: i + 1, label: `a${i + 1}`, name: `${renamed && i === 699 ? 'Now' : 'Was'} ${i} ${'x'.repeat(100)}`, reads: undefined }));
  const { tab } = tabWith({
    'Page.captureAgentSnapshot': (p) => snapshot(p, { elements: many() }),
    'Page.agentNodesAlive': () => ({ documentId: 'D1', nodes: [{ ...many()[699], reads: `Now 699 ${'x'.repeat(100)}`, state: 'alive', placement: 'view' }] }),
  });
  await act.observe(tab);
  const { shown } = (await import(pathToFileURL(path.join(tmp, 'all.mjs')).href)).pageOf(tab.letters);
  shown.set('a700', { role: 'button', name: many()[699].name });
  renamed = true;
  const text = await act.observe(tab);
  check(/more not shown/.test(text) && shown.get('a700').name.startsWith('Was'), 'an element a cut listing left out keeps the name it was seen with', shown.get('a700').name.slice(0, 20));
}
{
  // The browser compares with a document's last three listings only.
  let made = 0;
  const captures = (p) => {
    const at = p.since ? made - Number(p.since.slice(1)) < 3 : null;
    return snapshot(p, { listingId: `L${++made}`, ...(at === false ? { baseline: false, delta: undefined } : {}) });
  };
  for (const lights of [2, 3]) {
    const { tab, sent } = tabWith({ 'Page.captureAgentSnapshot': captures });
    await act.observe(tab, 'full');
    for (let i = 0; i < lights; i++) await act.afterAction(tab, [], { actionId: i }, 'none');
    sent.length = 0;
    const text = await act.afterAction(tab, ['Did it.'], { actionId: 9 }, 'changes');
    const shots = sent.filter((x) => x.method === 'Page.captureAgentSnapshot');
    if (lights === 2) check(shots.length === 1 && /^Did it\.\n\n\+ /.test(text), 'after two light answers "changes" still says only what changed', text);
    else {
      check(/^Did it\.\nToo many light answers .* this is the whole page\.\n\nTab t1 /.test(text), 'after three, also when observe had options of its own, it gives the whole page and says why', text);
      check(shots.length === 1 && shots[0].params.offscreenMode === 'summary', 'in one snapshot, with the default options', JSON.stringify(shots.map((x) => x.params)));
    }
  }
}
{
  // One snapshot is enough on a new document, whatever observe was asked for.
  for (const after of ['none', 'changes']) {
    const { tab, sent } = tabWith({
      'Page.agentSettle': () => {
        tab.browser.onEvent({ method: 'Page.frameNavigated', sessionId: 'S', params: { frame: { id: 'T', url: 'http://x/n' }, type: 'Navigation' } });
        return { settle: { settled: true, afterMs: 0 } };
      },
      'Page.captureAgentSnapshot': (p) => snapshot(p, p.since ? { baseline: false, delta: undefined } : {}),
    });
    await act.observe(tab, 'full', 'all');
    sent.length = 0;
    const text = await act.afterAction(tab, [], { actionId: 1 }, after);
    const shots = sent.filter((x) => x.method === 'Page.captureAgentSnapshot');
    check(shots.length === 1 && shots[0].params.scope === 'on' && !/Too many/.test(text), `after "${after}" on a new page takes one snapshot, with the default options`, JSON.stringify(shots.map((x) => x.params)));
  }
}
{
  // An element with no name is known by its text.
  let text = 'Keep';
  const now = () => ({ ...save, name: undefined, reads: text });
  const { tab } = tabWith({
    'Page.captureAgentSnapshot': (p) => snapshot(p, { elements: [now()] }),
    'Page.agentNodesAlive': () => ({ documentId: 'D1', nodes: [{ ...now(), state: 'alive', placement: 'view' }] }),
  });
  await act.observe(tab);
  text = 'Delete all';
  await act.afterAction(tab, [], { actionId: 1 }, 'none');
  const why = await refusal(() => act.resolve(tab, `${tab.letters}1`));
  check(/it now reads "Delete all"/.test(why ?? ''), 'an unnamed element whose text changed is refused as not seen', why);
}
{
  // A frame is only looked in: behind a dialog or out of view it will do.
  const frames = tabWith({
    'Page.agentNodesAlive': { documentId: 'D1', nodes: [{ ...save, state: 'alive', placement: 'behind', behind: { kind: 'dialog', name: 'D' }, behindOpen: true }] },
    'DOM.describeNode': { node: { frameId: 'F' } },
  });
  await act.observe(frames.tab);
  const why = await refusal(() => act.observeAfter(frames.tab, { selector: 'p', frame: `${frames.tab.letters}1` }));
  check(why === null && frames.last('Page.agentSettle').until.frameId === 'F', 'a frame behind a dialog is waited in', why);
}
{
  // Browsers that know no until (no untilSeen in the answer) or not this one.
  const old = tabWith({ 'Page.agentSettle': { settle: { settled: true, afterMs: 0 } } });
  let r = await act.observeAfter(old.tab, { xpath: '//a' });
  check(!r.isError && /^This browser cannot wait for xpath "\/\/a" to be visible: the page was only left to settle\..*\n\nTab t1 /.test(r.text), 'a browser without until lists the settled page, no error', r.text);
  const older = tabWith({
    'Page.agentSettle': (p) => {
      if (p.until) throw new CdpError('Page.agentSettle', -32602, 'until names nothing to wait for');
      return { settle: { settled: true, afterMs: 0 } };
    },
  });
  r = await act.observeAfter(older.tab, { xpath: '//a' });
  check(!r.isError && /^This browser cannot wait for/.test(r.text), 'nor one that does not know this condition', r.text);
}
{
  const bad = tabWith({ 'Page.agentSettle': () => { throw new CdpError('Page.agentSettle', -32602, 'until.selector is not a valid selector'); } });
  const why = await refusal(() => act.observeAfter(bad.tab, { selector: 'p[' }));
  check(why === 'Nothing was waited for: selector "p[" to be visible: until.selector is not a valid selector.', 'a selector the browser cannot read is refused by name', why);
}
{
  let state = 'alive';
  const { tab, sent, last } = tabWith({ 'Page.agentNodesAlive': () => ({ documentId: 'D1', nodes: [{ ...save, agentNodeId: 41, state }] }) });
  await act.observe(tab);
  const id = `${tab.letters}1`;
  let r = await act.observeAfter(tab, { gone: id });
  check(last('Page.agentSettle').until?.goneAgentNodeId === 41 && !r.isError, 'gone waits for the element the id names');
  state = 'gone';
  sent.length = 0;
  r = await act.observeAfter(tab, { gone: id });
  check(!r.isError && !sent.some((s) => s.params.until) && r.text.includes(`for ${id} to go: it came.`), 'an element gone already needs no wait', r.text);
  const why = await refusal(() => act.observeAfter(tab, { gone: 'zzz4' }));
  check(/is not an id any listing gave/.test(why ?? ''), 'an id no listing gave is refused', why);
}
{
  const t = tabWith();
  t.tab.browser.conn.send = ((send) => (m, p) => {
    if (m !== 'Page.agentSettle' || !p.until) return send(m, p);
    setTimeout(() => t.tab.dialogOpened({ type: 'alert', message: 'Hi' }), 5);
    return new Promise(() => {});
  })(t.tab.browser.conn.send);
  const r = await act.observeAfter(t.tab, { text: 'x' });
  check(r.isError && r.text === 'Stopped waiting for text "x" to show.\nA alert dialog opened: "Hi". The page waits until it is answered; call dialog.', 'a dialog ends the wait and is told', r.text);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
