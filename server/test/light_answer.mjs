// The light answer (after: "none") on a local page, headless: a click, a type,
// a press, a scroll, a navigation, a click that opens a dialog, a layer or a
// tab, one on an element that vanishes, and what the click
// asked the site for. Each answer must give the facts (the value read back, the focus by
// id, the address, what opened, the count of changes), without a picture, and
// ids must go on working or be refused as after any other action.
// Usage: node test/light_answer.mjs [server.mjs] [--print]
//   --print writes every answer whole, to lay two servers' answers side by side.
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const print = process.argv.includes('--print');
const serverPath = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? path.resolve(here, '../../plugin/dist/server.mjs');

const PAGES = {
  '/': `<!doctype html><title>Light</title>
<input id="name" aria-label="Name"> <input id="mail" aria-label="Mail"> <input maxlength="3" aria-label="Short">
<p id="out" role="status"></p>
<button onclick="out.textContent='Counted '+(++n); more.append(document.createElement('button'))">Count</button>
<span id="more"></span>
<button onclick="save.textContent='Saved'">Rename</button> <button id="save" onclick="out.textContent='save pressed'">Save</button>
<button onclick="hid.style.display='none'">Hide</button> <button id="hid">Hidden soon</button>
<button onclick="alert('Careful')">Alert</button>
<button onclick="this.textContent='Clicked '+(this.n=(this.n||0)+1)+' times'">Clicked 0 times</button>
<button onclick="this.remove()">Vanish</button>
<button onclick="dlg.showModal()">Modal</button> <dialog id="dlg" aria-label="Terms"><button onclick="dlg.close()">Close</button></dialog>
<button onclick="fetch('/answer').then(()=>{out.textContent='Later'})">Soon</button>
<a href="/two" target="_blank" rel="opener">New tab</a> <a href="/two">Two</a>
<script>let n=0</script><div style="height:3000px"></div>`,
  '/two': '<!doctype html><title>Second</title><button>On two</button><button onclick="window.close()">Close me</button>',
};
const site = http.createServer((req, res) => {
  setTimeout(() => {
    res.writeHead(PAGES[req.url] ? 200 : 404, { 'content-type': 'text/html' });
    res.end(PAGES[req.url] ?? '');
  }, req.url === '/answer' ? 400 : 0);
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${site.address().port}`;

const env = { ...process.env };
delete env.CLAUDE_CODE_SESSION_ID;
delete env.CHROMAPHORE_BROWSER;
if (process.env.CHROMAPHORE_TEST_BROWSER) env.CHROMAPHORE_BROWSER = process.env.CHROMAPHORE_TEST_BROWSER;
const client = new Client({ name: 'light-answer-test', version: '0' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [serverPath], env, stderr: 'inherit' }));

let failures = 0;
const check = (ok, what, got) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${ok || print || got === undefined ? '' : `\n     got: ${got}`}`);
  if (!ok) failures++;
};
async function call(name, args = {}) {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 60_000 });
  const text = r.content.map((c) => c.text ?? '').join('\n').replaceAll(base, 'http://site');
  if (print) console.log(`== ${name} ${JSON.stringify(args)}${r.isError ? ' ERROR' : ''}\n${text}\n`);
  return { text, isError: !!r.isError };
}
const light = (name, args = {}) => call(name, { ...args, after: 'none' });

let r = await call('browser_open', { profile: 'temp', headless: true, seed: 1, url: `${base}/` });
const id = (role, name, from = r.text) => new RegExp(`^([a-z]+\\d+) ${role} "${name}"`, 'm').exec(from)?.[1];
const b = Object.fromEntries(['Count', 'Rename', 'Save', 'Hide', 'Hidden soon', 'Alert', 'Vanish', 'Modal', 'Soon', 'Clicked 0 times'].map((n) => [n, id('button', n)]));
const name = id('textbox', 'Name'), mail = id('textbox', 'Mail'), short = id('textbox', 'Short'), newTab = id('link', 'New tab'), two = id('link', 'Two');
const first = r.text;

r = await light('type', { id: name, text: 'Ada', exact: true });
check(r.text.startsWith(`Typed 3 character(s) into ${name}.`) && r.text.includes(`Focus on ${name}`) && /element change\(s\) not listed/.test(r.text), 'type: what was typed, the focus by id, the count', r.text);
check(!/snapshot_id/.test(r.text), 'no picture was taken, so no snapshot_id', r.text);
r = await light('paste', { id: short, text: 'abcdef' });
check(/The field does not hold the text afterwards/.test(r.text), 'paste: the field, read back, does not hold it all', r.text);
await light('click', { id: name });
r = await light('press', { keys: 'Tab' });
check(r.text.includes(`Focus on ${mail}`), 'press: the focus moved to the next field', r.text);
r = await light('click', { id: b.Count });
check(/Announced \(status\): "Counted 1"/.test(r.text) && r.text.includes(`Focus on ${b.Count}`) && /[1-9]\d* element change/.test(r.text), 'click: what the page announced, the focus, the count', r.text);
r = await light('click', { id: b.Soon });
check(/Announced \(status\): "Later"/.test(r.text), 'what the click asked the site for, 400 ms later, is still in its answer', r.text);

// The element acted on tells its own new name, and counts as seen with it.
for (const n of [1, 2, 3]) {
  r = await light('click', { id: b['Clicked 0 times'] });
  check(!r.isError && r.text.includes(`${b['Clicked 0 times']} now reads "Clicked ${n} times".`), `click ${n} on a counter goes through and tells its name`, r.text);
}

// Ids after a light answer.
await light('click', { id: b.Rename });
r = await light('click', { id: b.Save });
check(r.isError && /was button "Save" when you saw it; it now reads "Saved"/.test(r.text), 'a button the light action renamed is refused: nobody was told', r.text);
r = await light('click', { id: b.Save });
check(!r.isError && /save pressed/.test(r.text), 'and clicked once that was said', r.text);
r = await call('click', { id: b.Save });
check(/more not shown|\+ [a-z]+\d+ button|this is the whole page/.test(r.text) && /Saved/.test(r.text), 'after "changes" tells what the light answers left out', r.text);
await light('click', { id: b.Count });
r = await call('click', { id: b.Save });
check(/^\+ [a-z]+\d+ button/m.test(r.text) && !/whole page/.test(r.text), 'with one light answer between, as what changed since the last listing', r.text);
await light('click', { id: b.Hide });
r = await light('click', { id: b['Hidden soon'] });
check(r.isError && /no longer listed/.test(r.text), 'one it hid is refused as no longer listed', r.text);
r = await light('click', { id: b.Vanish });
check(/element change/.test(r.text) && !r.isError, 'a click on an element that vanishes is answered', r.text);
r = await light('click', { id: b.Vanish });
check(r.isError && /no longer on the page/.test(r.text), 'and its id is refused after', r.text);
r = await light('click', { id: b.Modal });
check(/Opened: dialog "Terms" \(blocks the page\)/.test(r.text), 'a layer that opened is named', r.text);
r = await light('click', { id: b.Count });
check(r.isError && /is behind dialog "Terms" now/.test(r.text), 'an id behind it is refused, naming it', r.text);
r = await light('press', { keys: 'Escape' });
check(/Closed: dialog "Terms"/.test(r.text), 'a layer that closed is named', r.text);

r = await light('click', { id: b.Alert });
check(/A alert dialog opened: "Careful"/.test(r.text), 'a JavaScript dialog is told', r.text);
r = await light('dialog', { accept: true });
check(/Accepted the alert dialog/.test(r.text) && !r.isError, 'and answered', r.text);
r = await light('scroll', { direction: 'down', amount: 600 });
check(/Scrolled to 0,[1-9]\d*/.test(r.text), 'scroll: how far the page is scrolled', r.text);
r = await light('click', { id: newTab });
check(/^A new tab opened: t2, for http:\/\/site\/two\.$/m.test(r.text) && (r.text.match(/new tab/gi) ?? []).length === 1, 'a new tab is told, once, by its id', r.text);
r = await call('tab_select', { tab: 't2' });
r = await light('click', { id: id('button', 'Close me', r.text) });
check(/^Clicked [a-z]+\d+ \(the tab closed before the browser confirmed it\)\.\nTab t2 closed\./.test(r.text) && !r.isError, 'a tab that closes itself on the click: the click and that', r.text);
await call('tab_select', { tab: 't1' });
r = await light('click', { id: two });
check(/URL now http:\/\/site\/two/.test(r.text) && /Title now "Second"/.test(r.text), 'a click that navigates: the new address and title', r.text);
r = await light('click', { id: name });
check(r.isError && /from a page this tab has since left/.test(r.text), 'an id of the page left is refused', r.text);
r = await light('navigate', { url: `${base}/` });
check(/URL now http:\/\/site\//.test(r.text) && !/snapshot_id/.test(r.text), 'navigate: the address, no picture', r.text);
r = await call('observe');
check(/snapshot_id s\d+/.test(r.text) && id('button', 'Count', r.text) && id('button', 'Count', r.text) !== id('button', 'Count', first), 'observe lists the page with a picture and ids of its own', r.text.slice(0, 300));
r = await call('click', { id: id('button', 'Count', r.text) });
check(/snapshot_id s\d+/.test(r.text) && /^\+ /m.test(r.text), 'after "changes" is as it was', r.text);

// As far back as the browser compares, also with options of observe's own.
for (const lights of [2, 3]) {
  r = await call('observe', { offscreen: 'full' });
  for (let i = 0; i < lights; i++) await light('click', { id: id('button', 'Count', r.text) });
  r = await call('press', { keys: 'Escape' });
  const whole = /^Too many light answers/m.test(r.text) && /^Tab t1 /m.test(r.text);
  const changes = !/^Tab t1 /m.test(r.text) && (r.text.match(/^\+ [a-z]+\d+ button/gm) ?? []).length === lights;
  check(lights === 3 ? whole : changes, `${lights} light answers after observe with offscreen "full", then "changes": ${lights === 3 ? 'the whole page, and why' : 'what changed'}`, r.text);
}

await call('browser_close');
await client.close();
site.close();
console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
