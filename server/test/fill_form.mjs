// Live end-to-end test of fill_form and the after ("none" | "changes" | "full")
// option across text, textarea, contenteditable, password, select, checkbox,
// radio, date, colour, slider, census stop rules, rebinding, drift, and
// refusals.
// Usage: node test/fill_form.mjs [chrome.exe] [--headed]
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const exe = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? process.env.CHROMAPHORE_TEST_BROWSER;
const headed = process.argv.includes('--headed');

let failed = 0;
function check(ok, msg) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`);
  if (!ok) failed++;
}

const PAGE = `<!doctype html><meta charset="utf-8"><title>Form test</title>
<style>
  body { font: 14px/1.4 sans-serif; padding: 16px; }
  label { display: block; margin: 6px 0; }
  #ed { border: 1px solid #888; min-height: 28px; padding: 4px; width: 260px; }
  #modal { position: fixed; inset: 0; background: rgba(0,0,0,0.4); display: none; align-items: center; justify-content: center; }
  #modal.open { display: flex; }
  #modal .box { background: #fff; padding: 20px; }
  #pop { position: fixed; top: 80px; left: 40px; width: 220px; background: #fff; border: 1px solid #333; padding: 8px; }
</style>
<h1>Sign up</h1>
<form id="f" onsubmit="return false">
  <label>Name <input id="name" type="text" value="Old Name"></label>
  <label>Secret <input id="pw" type="password"></label>
  <label>Bio <textarea id="bio"></textarea></label>
  <div id="ed" contenteditable="true" role="textbox" aria-label="Editor"></div>
  <label>Country <select id="country"><option value="us">United States</option><option value="ca">Canada</option><option value="jp">Japan</option></select></label>
  <label><input id="agree" type="checkbox"> Agree to terms</label>
  <label><input id="optA" type="radio" name="plan" value="a" checked> Plan A</label>
  <label><input id="optB" type="radio" name="plan" value="b"> Plan B</label>
  <label>Start date <input id="day" type="date"></label>
  <label>Accent <input id="col" type="color" value="#000000"></label>
  <label>Level <input id="lvl" type="range" min="0" max="100" step="5" value="10"></label>
  <label>Locked <input id="locked" type="text" disabled></label>
  <label>Short secret <input id="pwShort" type="password" maxlength="3"></label>
</form>
<hr>
<section id="spa">
  <label>SPA filter <input id="spaA" type="text"></label>
  <label>SPA next <input id="spaB" type="text"></label>
</section>
<section id="popsec">
  <label>With popup <input id="popField" type="text"></label>
  <div id="pop" popover="auto" role="listbox" aria-label="Suggestions"><div role="option">Suggestion 1</div></div>
</section>
<section id="alertsec">
  <label>Alert trigger <input id="trigAlert" type="text"></label>
  <label>After alert <input id="afterAlert" type="text"></label>
</section>
<section id="dyn">
  <label>Trigger add <input id="trigAdd" type="text"></label>
  <div id="extraSlot"></div>
  <label>After add <input id="afterAdd" type="text"></label>
</section>
<section id="rem">
  <label>Trigger disable <input id="trigDis" type="text"></label>
  <label>Will disable <input id="willDis" type="text"></label>
</section>
<section id="reb">
  <label>Trigger remake <input id="trigRem" type="text"></label>
  <div id="remSlot"><label>Remade field <input id="remTarget" type="text"></label></div>
</section>
<section id="drf">
  <label>Drift A <input id="driftA" type="text"></label>
  <label>Drift B <input id="driftB" type="text"></label>
</section>
<section id="dlg">
  <label>Trigger dialog <input id="trigDlg" type="text"></label>
  <label>After dialog <input id="afterDlg" type="text"></label>
</section>
<div id="modal" role="dialog" aria-modal="true" aria-label="Confirm modal"><div class="box"><p>Blocked</p><button id="closeModal">Close</button></div></div>
<button id="bump">Bump</button>
<p id="status" role="status"></p>
<script>
  document.getElementById('trigAdd').addEventListener('input', () => {
    if (!document.getElementById('addedField')) {
      const l = document.createElement('label');
      l.innerHTML = 'Extra code <input id="addedField" type="text" required>';
      document.getElementById('extraSlot').appendChild(l);
    }
  });
  document.getElementById('trigDis').addEventListener('input', () => {
    document.getElementById('willDis').disabled = true;
  });
  document.getElementById('trigRem').addEventListener('input', () => {
    if (!window.__remade) {
      window.__remade = true;
      document.getElementById('remSlot').innerHTML = '<label>Remade field <input id="remTarget2" type="text"></label>';
    }
  });
  document.getElementById('driftB').addEventListener('input', () => {
    document.getElementById('driftA').value = '';
  });
  document.getElementById('trigDlg').addEventListener('input', () => {
    document.getElementById('modal').classList.add('open');
  });
  document.getElementById('closeModal').addEventListener('click', () => {
    document.getElementById('modal').classList.remove('open');
  });
  let n = 0;
  document.getElementById('bump').addEventListener('click', () => {
    document.getElementById('status').textContent = 'Bumped ' + (++n);
  });
  document.getElementById('spaA').addEventListener('input', (e) => {
    history.replaceState(null, '', '#q=' + encodeURIComponent(e.target.value));
  });
  document.getElementById('popField').addEventListener('input', () => {
    const p = document.getElementById('pop');
    if (!p.matches(':popover-open')) p.showPopover();
  });
  document.getElementById('trigAlert').addEventListener('change', () => {
    alert('Validation alert!');
  });
</script>`;

const site = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(PAGE);
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${site.address().port}`;

const client = new Client({ name: 'fill-form-test', version: '0' });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [path.resolve(here, '../../plugin/dist/server.mjs')],
    env: { ...process.env, ...(exe ? { CHROMAPHORE_BROWSER: exe } : {}), CLAUDE_CODE_SESSION_ID: '' },
    stderr: 'inherit',
  }),
);

async function call(name, args = {}) {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 180_000 });
  const text = r.content.map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n');
  return { isError: !!r.isError, text };
}

async function js(expression) {
  const r = await call('eval_js', { expression: `JSON.stringify(${expression})` });
  if (r.isError) throw new Error(`eval_js failed: ${r.text}`);
  return JSON.parse(r.text);
}

function idOf(listing, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`^([a-z]+\\d+) (?:textbox|searchbox|combobox|checkbox|radio|slider|button|date|color|spinbutton|switch)(?: input)? "${escaped}"`, 'im').exec(listing);
  return m?.[1];
}

try {
  // 0. Check schema exposes fill_form and after (and no quiet).
  const { tools } = await client.listTools();
  const byName = new Map(tools.map((t) => [t.name, t]));
  check(byName.has('fill_form'), 'fill_form tool is registered');
  check(byName.has('select_option') && !byName.has('select'), 'select_option tool is registered and select is removed');
  const acting = ['click', 'hover', 'type', 'press', 'scroll', 'drag', 'paste', 'select_option', 'fill_date', 'pick_color', 'upload', 'dialog', 'navigate', 'fill_form'];
  for (const name of acting) {
    const props = Object.keys(byName.get(name)?.inputSchema?.properties ?? {});
    check(props.includes('after') && !props.includes('quiet'), `${name} exposes after and not quiet`);
  }

  let r = await call('browser_open', { profile: 'temp', headless: !headed });
  check(!r.isError, `browser_open succeeded (${r.text.split('\n')[0]})`);

  // 1. navigate with after: "none" suppresses element listing while keeping URL & title.
  r = await call('navigate', { url: `${origin}/`, after: 'none' });
  check(
    !r.isError && !/button "Bump"/.test(r.text) && /URL now /.test(r.text) && /Title now "Form test"/.test(r.text),
    'navigate with after: "none" suppresses element listing while showing URL and title',
  );

  r = await call('observe', { offscreen: 'full' });
  const list = r.text;
  const ids = {
    name: idOf(list, 'Name'),
    pw: idOf(list, 'Secret'),
    pwShort: idOf(list, 'Short secret'),
    bio: idOf(list, 'Bio'),
    ed: idOf(list, 'Editor'),
    country: idOf(list, 'Country'),
    agree: idOf(list, 'Agree to terms'),
    optB: idOf(list, 'Plan B'),
    day: idOf(list, 'Start date'),
    col: idOf(list, 'Accent'),
    lvl: idOf(list, 'Level'),
    locked: idOf(list, 'Locked'),
    spaA: idOf(list, 'SPA filter'),
    spaB: idOf(list, 'SPA next'),
    popField: idOf(list, 'With popup'),
    trigAlert: idOf(list, 'Alert trigger'),
    afterAlert: idOf(list, 'After alert'),
    trigAdd: idOf(list, 'Trigger add'),
    afterAdd: idOf(list, 'After add'),
    trigDis: idOf(list, 'Trigger disable'),
    willDis: idOf(list, 'Will disable'),
    trigRem: idOf(list, 'Trigger remake'),
    remTarget: idOf(list, 'Remade field'),
    driftA: idOf(list, 'Drift A'),
    driftB: idOf(list, 'Drift B'),
    trigDlg: idOf(list, 'Trigger dialog'),
    afterDlg: idOf(list, 'After dialog'),
    bump: idOf(list, 'Bump'),
  };
  check(Object.values(ids).every(Boolean), `all form controls found (${Object.entries(ids).filter(([, v]) => !v).map(([k]) => k).join(', ') || 'all 28'})`);

  // 2. after modes on click, hover, select_option, and same-document navigate.
  r = await call('click', { id: ids.bump, after: 'none' });
  check(!r.isError && /element change\(s\) not listed \(after: "none"\)/.test(r.text) && !/^\+ /m.test(r.text), 'click with after: "none" suppresses element changes');
  r = await call('click', { id: ids.bump, after: 'changes' });
  check(!r.isError && /Bumped 2/.test(r.text) && !/^Tab t\d+ · /m.test(r.text), 'click with after: "changes" returns delta only');
  r = await call('click', { id: ids.bump, after: 'full' });
  check(!r.isError && /^Tab t\d+ · /m.test(r.text) && /button "Bump"/.test(r.text), 'click with after: "full" returns full page listing');
  r = await call('hover', { id: ids.bump, after: 'none' });
  check(!r.isError && /The pointer is on /.test(r.text) && !/^Tab t\d+ · /m.test(r.text), 'hover supports after: "none"');
  r = await call('select_option', { id: ids.country, values: ['Canada'], after: 'full' });
  check(!r.isError && /Selected "Canada"/.test(r.text) && /^Tab t\d+ · /m.test(r.text), 'select_option supports after: "full"');
  r = await call('navigate', { url: `${origin}/#section1` });
  check(!r.isError && /URL now .*#section1/.test(r.text) && !/^Tab t\d+ · /m.test(r.text), 'same-document navigate defaults to delta (after: "changes")');

  // 3. Multi-field fill_form covering every control kind in one call.
  const longBio = 'Line one of the biography.\nLine two with details.';
  r = await call('fill_form', {
    fields: [
      { id: ids.name, value: 'Ada Lovelace' },
      { id: ids.pw, value: 's3cr3t!' },
      { id: ids.bio, value: longBio, how: 'auto' },
      { id: ids.ed, value: 'Rich note', how: 'paste' },
      { id: ids.country, value: 'Japan' },
      { id: ids.agree, value: 'true' },
      { id: ids.optB, value: 'true' },
      { id: ids.day, value: '2026-12-08' },
      { id: ids.col, value: '#3366cc' },
      { id: ids.lvl, value: '75' },
    ],
    exact: true,
    after: 'none',
  });
  check(!r.isError && /Filled 10 of 10 fields\./.test(r.text), `fill_form filled all 10 diverse fields (${r.text.split('\n')[0]})`);
  const vals = await js(`({
    name: document.getElementById('name').value,
    pw: document.getElementById('pw').value,
    bio: document.getElementById('bio').value,
    ed: document.getElementById('ed').textContent.trim(),
    country: document.getElementById('country').value,
    agree: document.getElementById('agree').checked,
    optB: document.getElementById('optB').checked,
    day: document.getElementById('day').value,
    col: document.getElementById('col').value,
    lvl: document.getElementById('lvl').value,
  })`);
  check(
    vals.name === 'Ada Lovelace' &&
      vals.pw === 's3cr3t!' &&
      vals.bio === longBio &&
      vals.ed === 'Rich note' &&
      vals.country === 'jp' &&
      vals.agree === true &&
      vals.optB === true &&
      vals.day === '2026-12-08' &&
      vals.col === '#3366cc' &&
      vals.lvl === '75',
    `DOM holds all 10 expected values (${JSON.stringify(vals)})`,
  );

  // 4. Clearing a field with "" and refusing a line break in a single-line input.
  r = await call('fill_form', { fields: [{ id: ids.name, value: '' }], after: 'none' });
  check(!r.isError && /cleared, verified\./.test(r.text) && (await js(`document.getElementById('name').value`)) === '', 'fill_form clears a field when value is ""');

  r = await call('fill_form', { fields: [{ id: ids.name, value: 'a\nb' }], after: 'none' });
  check(r.isError && /single-line field/.test(r.text), 'fill_form refuses a line break in a single-line input (isError)');

  r = await call('fill_form', { fields: [{ id: ids.locked, value: 'nope' }], after: 'none' });
  check(r.isError && /disabled/.test(r.text), 'fill_form refuses a disabled field (isError)');

  // 4b. Password mismatch does not echo the password value.
  r = await call('fill_form', { fields: [{ id: ids.pwShort, value: 'hunter2' }], exact: true, after: 'none' });
  check(r.isError && /something else/.test(r.text) && !/hun/.test(r.text), 'password mismatch hides value ("something else")');

  // 4c. Same-document URL update (history.replaceState) does NOT stop fill_form.
  r = await call('fill_form', {
    fields: [
      { id: ids.spaA, value: 'shoes' },
      { id: ids.spaB, value: 'blue' },
    ],
    exact: true,
    after: 'none',
  });
  check(
    !r.isError &&
      /Filled 2 of 2 fields\./.test(r.text) &&
      (await js(`document.getElementById('spaB').value`)) === 'blue',
    'same-document history.replaceState does not stop fill_form',
  );

  // 4d. Transient listbox popup left open at the end is dismissed with Escape.
  r = await call('fill_form', { fields: [{ id: ids.popField, value: 'hello' }], exact: true, after: 'none' });
  const popStillOpen = await js(`document.getElementById('pop').matches(':popover-open')`);
  check(
    !r.isError &&
      /Filled 1 of 1 field\./.test(r.text) &&
      /dismissed with Escape/.test(r.text) &&
      !popStillOpen,
    `transient popup left open at end is dismissed with Escape (open=${popStillOpen}; ${r.text.split('\n').slice(0, 5).join(' | ')})`,
  );

  // 4e. Real JS alert() triggered when blurring field 1 stops immediately without hanging.
  const tAlert = Date.now();
  r = await call('fill_form', {
    fields: [
      { id: ids.trigAlert, value: 'oops' },
      { id: ids.afterAlert, value: 'never' },
    ],
    exact: true,
    after: 'none',
  });
  const alertMs = Date.now() - tAlert;
  check(
    !r.isError &&
      alertMs < 15_000 &&
      /Filled 1 of 2 fields, then stopped\./.test(r.text) &&
      /alert dialog/.test(r.text) &&
      /Validation alert!/.test(r.text),
    `real JS alert() stopped fill_form immediately without hanging (${alertMs} ms)`,
  );
  r = await call('dialog', { accept: true, after: 'none' });
  check(!r.isError && /Accepted the alert dialog/.test(r.text), 'dialog tool accepted the alert with after: "none"');

  // 5. Census stop rule: filling a field adds a new field -> stops before next target.
  r = await call('fill_form', {
    fields: [
      { id: ids.trigAdd, value: 'go' },
      { id: ids.afterAdd, value: 'should not run' },
    ],
    exact: true,
    after: 'none',
  });
  check(
    !r.isError &&
      /Filled 1 of 2 fields, then stopped\./.test(r.text) &&
      /added 1 new field: textbox "Extra code"/.test(r.text) &&
      (await js(`document.getElementById('afterAdd').value`)) === '',
    `fill_form stopped when a new field appeared (${r.text.split('\n').slice(0, 4).join(' | ')})`,
  );

  // 6. Census stop rule: filling a field disables a later target -> stops before it.
  r = await call('fill_form', {
    fields: [
      { id: ids.trigDis, value: 'lock' },
      { id: ids.willDis, value: 'nope' },
    ],
    exact: true,
    after: 'none',
  });
  check(
    !r.isError &&
      /Filled 1 of 2 fields, then stopped\./.test(r.text) &&
      /disabled/.test(r.text) &&
      (await js(`document.getElementById('willDis').value`)) === '',
    `fill_form stopped when a later target was disabled (${r.text.split('\n').slice(0, 4).join(' | ')})`,
  );

  // 7. Re-created later target is rebound by label and filled!
  r = await call('fill_form', {
    fields: [
      { id: ids.trigRem, value: 'swap' },
      { id: ids.remTarget, value: 'rebound ok' },
    ],
    exact: true,
    after: 'none',
  });
  check(
    !r.isError &&
      /Filled 2 of 2 fields\./.test(r.text) &&
      /re-created/.test(r.text) &&
      (await js(`document.getElementById('remTarget2')?.value`)) === 'rebound ok',
    `fill_form rebound a re-created later target by label (${r.text.split('\n').slice(0, 4).join(' | ')})`,
  );

  // 8. Drift check: later field clears earlier field -> reported in reply.
  r = await call('fill_form', {
    fields: [
      { id: ids.driftA, value: 'first' },
      { id: ids.driftB, value: 'second' },
    ],
    exact: true,
    after: 'none',
  });
  check(
    !r.isError && /is empty again after the other fields were filled/.test(r.text),
    `fill_form reported value drift on an earlier field`,
  );

  // 9. Blocking modal dialog opened mid-fill -> stops before next target.
  r = await call('fill_form', {
    fields: [
      { id: ids.trigDlg, value: 'open' },
      { id: ids.afterDlg, value: 'never' },
    ],
    exact: true,
    after: 'full',
  });
  check(
    !r.isError &&
      /Filled 1 of 2 fields, then stopped\./.test(r.text) &&
      /opened a dialog/.test(r.text) &&
      (await js(`document.getElementById('afterDlg').value`)) === '',
    `fill_form stopped when a blocking dialog opened (${r.text.split('\n').slice(0, 4).join(' | ')})`,
  );
  check(/^Tab t\d+ · /m.test(r.text) && /Open on top: dialog/.test(r.text), 'fill_form with after: "full" returned full listing showing the modal');

  await call('browser_close');
} finally {
  await client.close();
  site.close();
}

if (failed) {
  console.error(`\n${failed} check(s) failed.`);
  process.exit(1);
}
console.log('\nfill_form: all checks passed');
