// What the parts of an action's answer cost: the settle (alone, and with the
// action's report), the whole snapshot with and without its picture, and the
// light reads, on a small and a large page (docs/DESIGN.md, "The light
// answer"). Headless, a temporary profile, about 15 s.
// Usage: node spikes/spike_light_answer.mjs [chrome.exe]
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { BASE_SWITCHES, DEFAULT_EXE, headSwitches, launchPipe } from './cdp_pipe.mjs';

const exe = process.argv[2] ?? DEFAULT_EXE;
const page = (n) => `<!doctype html><title>n${n}</title><button id=b onclick="this.textContent='n'+Math.random()">Go</button>
<input id=i aria-label=Field>${Array.from({ length: n }, (_, i) => `<a href="#${i}">Link number ${i}</a> <span>some text ${i}</span>`).join('\n')}`;
const site = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(page(Number(q.url.slice(1)) || 5)); });
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'light-'));
const c = launchPipe(exe, [...BASE_SWITCHES, ...headSwitches(true), `--user-data-dir=${profile}`, '--fingerprint-seed=1']);
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
try {
  const { targetId } = await c.send('Target.createTarget', { url: 'about:blank', newWindow: true });
  const { sessionId } = await c.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (m, p = {}) => c.send(m, p, sessionId);
  await send('Page.enable');
  for (const n of [10, 700]) {
    await send('Page.navigate', { url: `http://127.0.0.1:${site.address().port}/${n}` });
    await new Promise((r) => setTimeout(r, 1000));
    const snap0 = await send('Page.captureAgentSnapshot', { format: 'jpeg', quality: 80, scope: 'on', offscreenMode: 'summary' });
    let since = snap0.listingId;
    const labels = snap0.elements.map((e) => e.label);
    const cost = {};
    const time = async (what, m, p) => {
      const t = performance.now();
      const r = await send(m, p);
      const k = (cost[what] ??= { ms: [], bytes: [] });
      k.ms.push(performance.now() - t);
      k.bytes.push(JSON.stringify(r).length);
      return r;
    };
    for (let i = 0; i < 7; i++) {
      const arm = async () => { const { armId } = await send('Page.agentSettleArm'); await send('Runtime.evaluate', { expression: 'b.focus();b.click()' }); return armId; };
      let armId = await arm();
      await time('agentReport', 'Page.agentReport', { armId, layerExitMs: 0 });
      armId = await arm();
      await time('settle', 'Page.agentSettle', { armId });
      armId = await arm();
      const s = await time('settle+report', 'Page.agentSettle', { armId, report: true });
      if (!i) console.log(n, 'settle+report', JSON.stringify(s), 'focused', JSON.stringify(await send('Input.readFocusedField')), 'element keys', Object.keys(snap0.elements[0]).join());
      await time('focus', 'Input.readFocusedField', {});
      await time('metrics', 'Page.getLayoutMetrics', {});
      await time('history', 'Page.getNavigationHistory', {});
      await time(`alive(${labels.length})`, 'Page.agentNodesAlive', { labels });
      await time('alive(1)+layers', 'Page.agentNodesAlive', { labels: labels.slice(0, 1), layers: true });
      const base = { scope: 'on', offscreenMode: 'summary' };
      await send('Runtime.evaluate', { expression: 'b.click()' });
      since = (await time('capture, no picture', 'Page.captureAgentSnapshot', { ...base, includeScreenshot: false, since })).listingId;
      await send('Runtime.evaluate', { expression: 'b.click()' });
      since = (await time('capture, picture', 'Page.captureAgentSnapshot', { ...base, format: 'jpeg', quality: 80, since })).listingId;
    }
    console.log(`page of ${n}: ${snap0.elements.length} elements`);
    for (const [k, v] of Object.entries(cost)) console.log(`  ${k.padEnd(22)} ${median(v.ms).toFixed(1).padStart(8)} ms ${String(median(v.bytes)).padStart(9)} bytes`);
  }
} finally {
  await c.send('Browser.close').catch(() => {});
  site.close();
  await new Promise((r) => setTimeout(r, 1500));
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
process.exit(0);
