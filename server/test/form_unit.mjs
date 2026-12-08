// Pure unit tests for fill_form's validation, control classification, value
// comparison, census diffing, and quiet-change wording without a browser.
// Usage: node test/form_unit.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chromaphore-form-unit-'));

try {
  await build({
    entryPoints: [
      path.resolve(here, '../src/form.ts'),
      path.resolve(here, '../src/listing.ts'),
    ],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outdir: path.join(tmp, 'out'),
    logLevel: 'silent',
  });

  const form = await import(pathToFileURL(path.join(tmp, 'out', 'form.js')).href);
  const listing = await import(pathToFileURL(path.join(tmp, 'out', 'listing.js')).href);

  // 1. validateFields
  assert.throws(() => form.validateFields([]), /no fields/);
  assert.throws(
    () => form.validateFields(Array.from({ length: 31 }, (_, i) => ({ id: `a${i + 1}`, value: 'x' }))),
    /at most 30/,
  );
  assert.throws(() => form.validateFields([{ id: '   ', value: 'x' }]), /has no id/);
  assert.throws(() => form.validateFields([{ id: 'a1', value: 'x', how: 'bogus' }]), /must be auto, keys or paste/);
  const ok = form.validateFields([
    { id: ' a1 ', value: 'hello' },
    { id: 'a2', value: 'world', how: 'paste' },
    { id: 'a3', value: '', how: 'keys' },
  ]);
  assert.deepEqual(ok, [
    { index: 0, id: 'a1', value: 'hello', how: 'auto' },
    { index: 1, id: 'a2', value: 'world', how: 'paste' },
    { index: 2, id: 'a3', value: '', how: 'keys' },
  ]);

  // 2. classifyControl and kindNameOf
  assert.equal(form.classifyControl({ tag: 'input', type: 'text', role: '', editable: false }), 'text');
  assert.equal(form.classifyControl({ tag: 'input', type: 'email', role: '', editable: false }), 'text');
  assert.equal(form.classifyControl({ tag: 'textarea', type: '', role: '', editable: false }), 'text');
  assert.equal(form.classifyControl({ tag: 'select', type: '', role: '', editable: false }), 'select');
  assert.equal(form.classifyControl({ tag: 'input', type: 'checkbox', role: '', editable: false }), 'check');
  assert.equal(form.classifyControl({ tag: 'input', type: 'radio', role: '', editable: false }), 'radio');
  assert.equal(form.classifyControl({ tag: 'input', type: 'date', role: '', editable: false }), 'datetime');
  assert.equal(form.classifyControl({ tag: 'input', type: 'time', role: '', editable: false }), 'datetime');
  assert.equal(form.classifyControl({ tag: 'input', type: 'datetime-local', role: '', editable: false }), 'datetime');
  assert.equal(form.classifyControl({ tag: 'input', type: 'color', role: '', editable: false }), 'color');
  assert.equal(form.classifyControl({ tag: 'input', type: 'range', role: '', editable: false }), 'range');
  assert.equal(form.classifyControl({ tag: 'input', type: 'file', role: '', editable: false }), 'file');
  assert.equal(form.classifyControl({ tag: 'input', type: 'submit', role: '', editable: false }), 'unsupported');
  assert.equal(form.classifyControl({ tag: 'div', type: '', role: 'switch', editable: false }), 'check');
  assert.equal(form.classifyControl({ tag: 'div', type: '', role: 'radio', editable: false }), 'radio');
  assert.equal(form.classifyControl({ tag: 'div', type: '', role: '', editable: true }), 'editable');
  assert.equal(form.classifyControl({ tag: 'button', type: '', role: 'button', editable: false }), 'unsupported');
  assert.equal(form.kindNameOf({ tag: 'textarea', type: '', role: '', editable: false }), 'textarea');
  assert.equal(form.kindNameOf({ tag: 'input', type: 'text', role: '', editable: false }), 'textbox');
  assert.equal(form.kindNameOf({ tag: 'div', type: '', role: '', editable: true }), 'editor');

  // 3. compareValue
  assert.equal(form.compareValue('hello', 'hello'), 'exact');
  assert.equal(form.compareValue('hello  world', '  HELLO world '), 'exact');
  assert.equal(form.compareValue('', ''), 'exact');
  assert.equal(form.compareValue('hello', ''), 'empty');
  assert.equal(form.compareValue('5551234567', '(555) 123-4567'), 'reformatted');
  assert.equal(form.compareValue('New York', 'New York, NY, USA'), 'contains');
  assert.equal(form.compareValue('abcdef', 'abc'), 'mismatch');
  // Case-sensitive mode (passwords) rejects wrong case instead of marking exact.
  assert.equal(form.compareValue('PassWord1', 'password1', true), 'mismatch');
  assert.equal(form.compareValue('PassWord1', 'PassWord1', true), 'exact');

  // 3b. navigatedIn ignores sameDocument, download, failed, subframe, and pre-action navigations.
  assert.equal(
    form.navigatedIn({ events: [{ kind: 'navigation', mainFrame: true, state: 'committed', url: 'https://example.com/next' }] }),
    'https://example.com/next',
  );
  assert.equal(
    form.navigatedIn({ events: [{ kind: 'navigation', mainFrame: true, sameDocument: true, state: 'committed', url: 'https://example.com/#step2' }] }),
    null,
  );
  assert.equal(
    form.navigatedIn({ events: [{ kind: 'navigation', mainFrame: true, isDownload: true, state: 'committed', url: 'https://example.com/file.pdf' }] }),
    null,
  );
  assert.equal(
    form.navigatedIn({ events: [{ kind: 'navigation', mainFrame: true, startedBeforeAction: true, state: 'committed', url: 'https://example.com/old' }] }),
    null,
  );
  assert.equal(
    form.navigatedIn({ events: [{ kind: 'navigation', mainFrame: false, state: 'committed', url: 'https://frame.example/' }] }),
    null,
  );
  assert.equal(
    form.navigatedIn({ events: [{ kind: 'navigation', mainFrame: true, state: 'failed', url: 'https://example.com/bad' }] }),
    null,
  );

  // 4. parseBoolean, isSimpleColor, numberOf, near
  for (const t of ['true', 'TRUE', 'yes', 'on', 'checked', '1', 'check']) {
    assert.equal(form.parseBoolean(t), true, `parseBoolean(${t})`);
  }
  for (const f of ['false', 'No', 'OFF', 'unchecked', '0', 'uncheck']) {
    assert.equal(form.parseBoolean(f), false, `parseBoolean(${f})`);
  }
  assert.equal(form.parseBoolean('maybe'), null);
  assert.equal(form.isSimpleColor('#3366cc'), true);
  assert.equal(form.isSimpleColor(' #ABCDEF '), true);
  assert.equal(form.isSimpleColor('#fff'), false);
  assert.equal(form.isSimpleColor('blue'), false);
  assert.equal(form.numberOf('42.5'), 42.5);
  assert.equal(form.numberOf('-3.5e1'), -35);
  assert.equal(form.numberOf('10px'), null);
  assert.equal(form.numberOf('NaN'), null);
  assert.equal(form.near(0.3, 0.1 + 0.2), true);
  assert.equal(form.near(10, 10.1), false);

  // 5. FormCensus and diffCensus
  const before = form.FormCensus.of({
    documentId: 'doc-1',
    layers: [{ kind: 'dialog', name: 'Modal', blocking: true }],
    controls: [
      { backendNodeId: 10, localRootFrameId: 'F1', kind: 'field', role: 'textbox', label: 'Name', disabled: false },
      { backendNodeId: 11, localRootFrameId: 'F1', kind: 'field', role: 'textbox', label: 'City', disabled: false },
      { backendNodeId: 12, localRootFrameId: 'F1', kind: 'field', role: 'textbox', label: 'Zip', disabled: false },
      { backendNodeId: 13, localRootFrameId: 'F1', kind: 'field', role: 'textbox', label: 'Promo', disabled: false },
    ],
    controlsCut: [],
  });
  const after = form.FormCensus.of({
    documentId: 'doc-1',
    layers: [
      { kind: 'dialog', name: 'Modal', blocking: true },
      { kind: 'listbox', name: 'Suggestions', blocking: false },
    ],
    controls: [
      { backendNodeId: 10, localRootFrameId: 'F1', kind: 'field', role: 'textbox', label: 'Name', disabled: false },
      // City re-created with new backendNodeId 21
      { backendNodeId: 21, localRootFrameId: 'F1', kind: 'field', role: 'textbox', label: 'City', disabled: false },
      // Zip disabled
      { backendNodeId: 12, localRootFrameId: 'F1', kind: 'field', role: 'textbox', label: 'Zip', disabled: true },
      // Promo removed; Extra added
      { backendNodeId: 30, localRootFrameId: 'F1', kind: 'field', role: 'textbox', label: 'Extra', required: true },
      // Button added
      { backendNodeId: 31, localRootFrameId: 'F1', kind: 'button', role: 'button', label: 'Apply' },
      // Control inside a newly opened popup layer (index 1) should not count as an added form field
      { backendNodeId: 32, localRootFrameId: 'F1', kind: 'field', role: 'textbox', label: 'Filter', layer: 1 },
      // Control in an unwatched frame
      { backendNodeId: 40, localRootFrameId: 'F2', kind: 'field', role: 'textbox', label: 'Card' },
    ],
    controlsCut: [],
  });
  assert.ok(before && after);
  const openAtStart = before.layerKeys();
  const watched = new Set(['F1']);
  const diff = form.diffCensus(before, after, openAtStart, watched);
  assert.equal(diff.remade.get('F1:11')?.backendNodeId, 21, 're-created field paired by frame, role and label');
  assert.deepEqual(diff.removed.map((c) => c.label), ['Promo']);
  assert.deepEqual(diff.nowDisabled.map((c) => c.label), ['Zip']);
  assert.deepEqual(diff.addedFields.map((c) => c.label), ['Extra']);
  assert.deepEqual(diff.addedButtons.map((c) => c.label), ['Apply']);
  assert.equal(form.describeControls(diff.addedFields), 'textbox "Extra" (required)');
  const outside = after.fieldsOutside(watched, openAtStart, before);
  assert.deepEqual(outside.map((c) => c.label), ['Card']);

  // Cut frame: missing control in a cut frame is not reported removed.
  const cutAfter = form.FormCensus.of({
    documentId: 'doc-1',
    layers: [],
    controls: [],
    controlsCut: ['F1'],
  });
  const cutDiff = form.diffCensus(before, cutAfter, openAtStart, watched);
  assert.equal(cutDiff.removed.length, 0, 'cut frame hides removals');

  // Ambiguous twins (alike > 1) are NOT paired as remade; controls inside a layer open at start DO count.
  const ambBefore = form.FormCensus.of({
    documentId: 'doc-2',
    layers: [{ kind: 'dialog', name: 'Modal', blocking: true }],
    controls: [
      { backendNodeId: 1, localRootFrameId: 'F1', kind: 'field', role: 'textbox', label: 'Item', layer: 0 },
    ],
    controlsCut: [],
  });
  const ambAfter = form.FormCensus.of({
    documentId: 'doc-2',
    layers: [{ kind: 'dialog', name: 'Modal', blocking: true }],
    controls: [
      { backendNodeId: 2, localRootFrameId: 'F1', kind: 'field', role: 'textbox', label: 'Item', layer: 0 },
      { backendNodeId: 3, localRootFrameId: 'F1', kind: 'field', role: 'textbox', label: 'Item', layer: 0 },
    ],
    controlsCut: [],
  });
  const ambDiff = form.diffCensus(ambBefore, ambAfter, ambBefore.layerKeys(), new Set(['F1']));
  assert.equal(ambDiff.remade.size, 0, 'ambiguous twins (alike > 1) are not rebound');
  assert.equal(ambDiff.removed.length, 1, 'old control in start-open modal counts as removed');
  assert.equal(ambDiff.addedFields.length, 2, 'new controls in start-open modal count as addedFields');

  // 6. formatQuietChange wording uses after: "none" and keeps URL/title/layers on a new document.
  const q = listing.formatQuietChange(
    {
      delta: { added: [{ agentNodeId: 1 }], removed: [], changed: [] },
      elements: [],
      layers: [],
    },
    'a',
  );
  assert.match(q, /1 element change\(s\) not listed \(after: "none"\)/);
  const qNew = listing.formatQuietChange(
    {
      baseline: false,
      url: 'https://example.com/new',
      title: 'New Page',
      elements: [],
      layers: [{ kind: 'dialog', name: 'Cookies', blocking: true }],
      heard: [],
    },
    'b',
  );
  assert.match(qNew, /URL now https:\/\/example\.com\/new/);
  assert.match(qNew, /Title now "New Page"/);
  assert.match(qNew, /Open on top: dialog "Cookies"/);

  console.log('form_unit: passed');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
