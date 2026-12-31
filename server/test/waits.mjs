// observe with until, on a local page with a frame of its own site and one of
// another (with a frame inside it), headless: every condition met, each run
// out with what was there instead, from when they count, a frame behind a
// dialog or gone, a cancel, and a tab that closes itself.
// Usage: node test/waits.mjs [server.mjs]
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPath = process.argv[2] ?? path.resolve(here, '../../plugin/dist/server.mjs');

const site = http.createServer((req, res) => {
  const other = `http://localhost:${site.address().port}`;
  const pages = {
    '/': `<!doctype html><title>Waits</title>
<button onclick="later(()=>{out.textContent='All done'})">Text</button>
<button onclick="later(()=>{box.style.height='20px'})">Box</button>
<button onclick="later(()=>{spin.hidden=true})">Spin</button> <div id="spin">Loading</div>
<button onclick="later(()=>this.remove())">Go away</button>
<button onclick="later(()=>history.pushState({},'','/pushed'))">Push</button>
<button onclick="setTimeout(()=>{location.href='/slow'},100)">Leave</button>
<button onclick="later(()=>window.open('/in'))">Tab</button>
<button onclick="later(()=>alert('Stop'))">Alert</button>
<button onclick="setTimeout(()=>history.pushState({},'','/late'),900)">Late push</button>
<button onclick="setTimeout(()=>window.open('/closes'),900)">Late tab</button>
<button onclick="setTimeout(()=>window.open('/in'),100)">Tab soon</button> <button onclick="setTimeout(()=>window.open('/in'),200)">Tab a bit later</button>
<button onclick="dlg.showModal()">Modal</button><dialog id="dlg" aria-label="Over"><p>Over it</p></dialog>
<button onclick="setTimeout(()=>document.querySelector('iframe').remove(),1200)">Drop frame</button>
<p id="out"></p><div id="box" style="width:20px;height:0"></div><p id="none" style="display:none">Not shown</p>
<iframe title="Own" src="/in"></iframe><iframe title="Other" src="${other}/mid"></iframe>
<script>const later=(f)=>setTimeout(f,2200)</script>`,
    '/in': '<!doctype html><title>In</title><p id="inner">Inside</p><button>In frame</button>',
    '/mid': '<!doctype html><title>Mid</title><p id="inner">Inside</p><iframe title="Nested" src="/in"></iframe>',
    '/closes': '<!doctype html><title>Closes</title><button onclick="setTimeout(()=>window.close(),1500)">Close later</button>',
    '/heavy': `<!doctype html><title>Heavy</title><p id="say"></p><div>${'<i></i>'.repeat(4000)}</div>
<script>const held=[];let last=performance.now();setInterval(()=>{const n=performance.now();if(n-last>60)held.push(n-last);last=n},4);
addEventListener('keydown',()=>{say.textContent='Said it'})</script>`,
    '/slow': '<!doctype html><title>Slow</title><p>Landed</p>',
  };
  setTimeout(() => {
    if (req.url === '/nothing') return void res.writeHead(204).end();
    res.writeHead(pages[req.url] ? 200 : 404, { 'content-type': 'text/html' });
    res.end(pages[req.url] ?? '');
  }, req.url === '/slow' ? 2200 : 0);
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${site.address().port}`;

const env = { ...process.env };
delete env.CLAUDE_CODE_SESSION_ID;
delete env.CHROMAPHORE_BROWSER;
if (process.env.CHROMAPHORE_TEST_BROWSER) env.CHROMAPHORE_BROWSER = process.env.CHROMAPHORE_TEST_BROWSER;
const client = new Client({ name: 'waits-test', version: '0' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [serverPath], env, stderr: 'inherit' }));

let failures = 0;
const check = (ok, what, got) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${ok || got === undefined ? '' : `\n     got: ${got.slice(0, 700)}`}`);
  if (!ok) failures++;
};
async function call(name, args = {}) {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 60_000 });
  return { text: r.content.map((c) => c.text ?? '').join('\n').replaceAll(base, 'http://site'), isError: !!r.isError };
}
const wait = (until) => call('observe', { until: { timeout_ms: 5000, ...until } });
const missed = (until) => call('observe', { until: { timeout_ms: 200, ...until } });
const came = (r) => !r.isError && /^Waited [\d.]+ s for .*: it came/.test(r.text) && /\nTab t\d+ /.test(r.text);

let r = await call('browser_open', { profile: 'temp', headless: true, seed: 1, url: `${base}/` });
const page = r.text;
const id = (role, name) => new RegExp(`^([a-z]+\\d+) ${role} "${name}"`, 'm').exec(page)?.[1];
const fresh = new Map();
const click = (name) => call('click', { id: fresh.get(name) ?? id('button', name), after: 'none' });
const own = id('Iframe', 'Own'), other = id('Iframe', 'Other'), nested = id('Iframe', 'Nested');

// Each of these comes about 2 s after its click, past the click's own settle.
await click('Text');
r = await wait({ text: 'all DONE' });
check(came(r) && /All done/.test(r.text), 'a text, whatever its case', r.text);
await click('Box');
r = await wait({ selector: '#box', state: 'box' });
check(came(r), 'a selector with a box', r.text);
await click('Spin');
r = await wait({ xpath: '//div[@id="spin"]', state: 'hidden' });
check(came(r), 'an XPath hidden, in the page without naming a frame', r.text);
await click('Go away');
r = await wait({ gone: id('button', 'Go away') });
check(came(r), 'an element gone', r.text);
await click('Push');
r = await wait({ url_changed: true });
check(came(r) && /http:\/\/site\/pushed/.test(r.text), 'the address changed since the click', r.text);
await click('Tab');
r = await wait({ new_tab: true, text: 'never there' });
check(came(r) && /it came \(one of them\)/.test(r.text), 'a new tab, or another condition', r.text);
await call('tab_select', { tab: 't1' });

r = await wait({ xpath: '//p[@id="none"]', state: 'attached' });
check(came(r), 'an XPath attached though not shown', r.text);
for (const [frame, what] of [[own, "its own site's frame"], [other, "another site's frame"], [nested, "a frame inside another site's"]]) {
  r = await wait({ selector: '#inner', frame });
  check(came(r), `a selector in ${what}`, r.text);
  r = await missed({ selector: '#inner', state: 'hidden', frame });
  check(r.isError && /Instead: one element matches, p#inner "Inside", is visible/.test(r.text), `and what was there in ${what} instead`, r.text);
}

r = await missed({ selector: '#none' });
check(r.isError && /^Waited 0\.\d s for selector "#none" to be visible: it did not come\. Instead: one element matches, p#none "Not shown", has no box \(display: none\)/.test(r.text) && /\nTab t1 /.test(r.text), 'run out: what was waited for, what was there, the listing', r.text);
r = await missed({ xpath: '//table' });
check(r.isError && /nothing matches the xpath/.test(r.text), 'run out: no match', r.text);
r = await missed({ text: 'nowhere', url_contains: '/thanks', appeared: true, new_tab: true, gone: id('button', 'Text') });
check(r.isError && /no frame shows that text; .*\(button "Text"\) is still on the page; no more elements show than before; the address is http:\/\/site\/pushed; no tab was opened since the last answer\./.test(r.text), 'run out: a clause for each condition', r.text);
r = await wait({ selector: 'p[' });
check(r.isError && /^Nothing was waited for: selector "p\[" .*not a valid selector/.test(r.text), 'a selector that does not parse', r.text);
r = await wait({ selector: 'p', frame: id('button', 'Text') });
check(r.isError && /is not a frame/.test(r.text), 'a frame that is none', r.text);

r = await missed({ xpath: '//p[@id="inner"]/text()', frame: own });
check(r.isError && /one node matches, the text "Inside", is in the document, but only an element can be more than attached/.test(r.text), 'run out: a text node by its text', r.text);

// From when they count: nothing told before, all that came since.
await call('navigate', { url: `${base}/#n`, after: 'none' });
r = await missed({ url_changed: true });
check(r.isError && /the address is http:\/\/site\/#n\./.test(r.text), "a navigation's own address does not meet the wait after it", r.text);
await call('eval_js', { expression: "history.pushState({},'','/js')" });
r = await missed({ url_changed: true });
check(came(r), 'an address eval_js set does: its answer told only a value', r.text);
await call('navigate', { url: `${base}/nothing`, after: 'none' });
r = await missed({ url_changed: true });
check(r.isError, 'a navigation that went nowhere (204) does not', r.text);
await call('navigate', { action: 'forward' });
r = await missed({ url_changed: true });
check(r.isError, 'nor one there was no page for', r.text);
r = await missed({ new_tab: true });
check(r.isError, 'nor a tab told of long ago', r.text);
r = await call('observe');
const now = r.text;
const press = (name) => call('click', { id: new RegExp(`^([a-z]+\\d+) button "${name}"`, 'm').exec(now)[1], after: 'none' });
await press('Late push');
await new Promise((r) => setTimeout(r, 1300));
r = await missed({ url_changed: true });
check(came(r) && /\/late/.test(r.text), 'an address that changed between the last answer and the wait does', r.text);
r = await missed({ url_changed: true });
check(r.isError, 'and only once', r.text);
await press('Late tab');
await new Promise((r) => setTimeout(r, 1300));
r = await missed({ new_tab: true });
check(came(r), 'so does a tab', r.text);

// One that opens around the end of the click's own answer is never lost.
for (const name of ['Tab soon', 'Tab a bit later']) {
  r = await press(name);
  const told = /^A new tab opened: t\d+, for http:\/\/site\/in\.$/m.test(r.text);
  r = await call('observe', { until: { new_tab: true, timeout_ms: 1500 } });
  check(told ? r.isError : came(r) && /A new tab opened: t\d+/.test(r.text), `${name}: told by the click's answer or met by the wait after it (${told ? 'told' : 'met'})`, r.text);
  await call('tab_select', { tab: 't1' });
}

// Cancelled: the wait lists nothing, and the next call works as if there were none.
const stop = new AbortController();
setTimeout(() => stop.abort(), 500);
await client.callTool({ name: 'observe', arguments: { until: { text: 'never there', timeout_ms: 20000 } } }, undefined, { signal: stop.signal }).catch(() => {});
await call('eval_js', { expression: "document.body.append(Object.assign(document.createElement('button'),{textContent:'Added since'}))" });
r = await call('press', { keys: 'Shift' }).then((x) => (x.isError ? call('press', { keys: 'Escape' }) : x));
check(/^\+ .*button "Added since"/m.test(r.text), 'after a cancelled wait the next answer tells all that changed since the last listing', r.text);

// And the page is no longer asked: an XPath this slow holds it up each time.
await call('tab_new', { url: `${base}/heavy` });
const held = async () => {
  await call('eval_js', { expression: 'void (held.length = 0)' });
  await new Promise((r) => setTimeout(r, 900));
  return JSON.parse((await call('eval_js', { expression: 'JSON.stringify(held)' })).text).length;
};
const slowly = { xpath: '//i[count(preceding-sibling::i) = 99999]', timeout_ms: 20000 };
const stopSlow = new AbortController();
const slowWait = client.callTool({ name: 'observe', arguments: { until: slowly } }, undefined, { signal: stopSlow.signal }).catch(() => {});
await new Promise((r) => setTimeout(r, 300));
const under = await held();
stopSlow.abort();
await slowWait;
const after = await held();
check(under > 0 && after === 0, `a cancelled wait no longer asks the page (held up ${under} times during it, ${after} after)`);

// An action made while a wait runs: the wait still says what came, in the end.
const [met] = await Promise.all([
  call('observe', { until: { text: 'Said it', timeout_ms: 2500 } }),
  new Promise((r) => setTimeout(r, 300)).then(() => call('press', { keys: 'Enter', after: 'none' })),
]);
check(came(met), 'a wait another call armed under still finds what came', met.text);
await call('tab_select', { tab: 't1' });

// A frame is only looked in: behind a dialog will do, and one gone is said.
const frameNow = new RegExp('^([a-z]+\\d+) Iframe "Own"', 'm').exec(now)[1];
await press('Drop frame');
r = await call('observe', { until: { selector: '#nope', frame: frameNow, timeout_ms: 2500 } });
check(r.isError && r.text.includes(`Instead: frame ${frameNow} is no longer on the page.`), 'a frame the page took away is said', r.text);
await press('Modal');
r = await wait({ selector: '#inner', frame: new RegExp('^([a-z]+\\d+) Iframe "Other"', 'm').exec(now)[1] });
check(came(r), 'a frame behind a dialog is waited in', r.text);
await call('press', { keys: 'Escape', after: 'none' });

// A tab that closes itself under a wait.
const tabs = (await call('tab_list')).text;
r = await call('tab_select', { tab: /(t\d+) .*\/closes$/m.exec(tabs)[1] });
await call('click', { id: /^([a-z]+\d+) button "Close later"/m.exec(r.text)[1], after: 'none' });
r = await wait({ text: 'never there' });
check(r.isError && /^Stopped waiting for text "never there" to show\.\nTab t\d+ closed\./.test(r.text), 'a tab that closes itself ends the wait and is told', r.text);
await call('tab_select', { tab: 't1' });

await call('navigate', { url: `${base}/` });
const again = (await call('observe')).text;
for (const role of ['button', 'Iframe']) for (const m of again.matchAll(new RegExp(`^([a-z]+\\d+) ${role} "([^"]+)"`, 'gm'))) fresh.set(m[2], m[1]);
await click('Alert');
r = await wait({ text: 'never there' });
check(r.isError && /^Stopped waiting for/.test(r.text) && /alert dialog opened: "Stop"/.test(r.text), 'a dialog ends the wait', r.text);
await call('dialog', { accept: true, after: 'none' });
await click('Leave');
r = await wait({ gone: fresh.get('Text') });
check(came(r) && /"Slow"/.test(r.text), 'an element that goes with its page', r.text);
r = await wait({ gone: id('button', 'Text') });
check(came(r), 'one that had gone with its page before', r.text);

await call('browser_close');
await client.close();
site.close();
console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
