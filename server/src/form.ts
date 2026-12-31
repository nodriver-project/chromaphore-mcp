// The fill_form tool: fills up to 30 form fields in one call, in order,
// reading each back and watching the form between fields via Page.agentSettle's
// control census, stopping at the first structural change.
import { CdpError } from './cdp.js';
import { ToolError, onActivePage, pageOf, type Dialog, type Tab } from './browser.js';
import { clip } from './listing.js';
import {
  CTRL,
  NO_TYPOS,
  afterAction,
  assertNoDialog,
  cancellable,
  moveTo,
  refusal,
  releaseIfDown,
  resolve,
  reveal,
  withPointer,
  withSession,
  worldOf,
  type AfterMode,
  type Target,
} from './actions.js';

export const MAX_FIELDS = 30;
export const PASTE_ABOVE_CHARS = 200;
export const FAMILIAR_TYPING_SPEED = 1.7;
export const TIME_BUDGET_MS = 150_000;

const SHOWN_VALUE_CHARS = 40;
const TRANSIENT_LAYERS = new Set(['menu', 'listbox', 'popover', 'picker']);

export type HowMode = 'auto' | 'keys' | 'paste';

export interface FormFieldInput {
  id: string;
  value: string;
  how?: HowMode;
}

export interface FillFormOptions {
  fields: FormFieldInput[];
  exact?: boolean;
  after?: AfterMode;
  signal?: AbortSignal;
}

export interface ValidatedField {
  index: number;
  id: string;
  value: string;
  how: HowMode;
}

export type FieldKind =
  | 'text'
  | 'editable'
  | 'select'
  | 'check'
  | 'radio'
  | 'datetime'
  | 'color'
  | 'range'
  | 'file'
  | 'unsupported';

export interface FieldReport {
  tag: string;
  type: string;
  role: string;
  editable: boolean;
  focused: boolean;
  active: string;
  value: string | null;
  checked: boolean | null;
  disabled: boolean;
  readonly: boolean;
  invalid: boolean;
  selected: string | null;
  options: string[];
  label: string;
}

export type ValueVerdict = 'exact' | 'reformatted' | 'contains' | 'empty' | 'mismatch';

// --- Pure validation, classification, and comparison helpers ----------------

export function validateFields(fields: FormFieldInput[]): ValidatedField[] {
  if (!Array.isArray(fields) || fields.length === 0) {
    throw new ToolError('fill_form was given no fields. Nothing was filled.');
  }
  if (fields.length > MAX_FIELDS) {
    throw new ToolError(
      `fill_form takes at most ${MAX_FIELDS} fields per call; this had ${fields.length}. Split it. Nothing was filled.`,
    );
  }
  const out: ValidatedField[] = [];
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    const id = typeof f?.id === 'string' ? f.id.trim() : '';
    if (!id) throw new ToolError(`Field ${i + 1} has no id. Nothing was filled.`);
    if (typeof f.value !== 'string') {
      throw new ToolError(`Field ${i + 1} (${id}) has no string value. Nothing was filled.`);
    }
    const how: HowMode = f.how ?? 'auto';
    if (how !== 'auto' && how !== 'keys' && how !== 'paste') {
      throw new ToolError(`Field ${id} has how "${String(how)}"; it must be auto, keys or paste. Nothing was filled.`);
    }
    out.push({ index: i, id, value: f.value, how });
  }
  return out;
}

export function classifyControl(r: Pick<FieldReport, 'tag' | 'type' | 'role' | 'editable'>): FieldKind {
  switch (r.tag) {
    case 'select':
      return 'select';
    case 'textarea':
      return 'text';
    case 'input':
      switch (r.type) {
        case 'checkbox':
          return 'check';
        case 'radio':
          return 'radio';
        case 'file':
          return 'file';
        case 'date':
        case 'time':
        case 'datetime-local':
        case 'month':
        case 'week':
          return 'datetime';
        case 'color':
          return 'color';
        case 'range':
          return 'range';
        case 'hidden':
        case 'submit':
        case 'button':
        case 'reset':
        case 'image':
          return 'unsupported';
        default:
          return 'text';
      }
    default:
      if (r.role === 'checkbox' || r.role === 'switch') return 'check';
      if (r.role === 'radio') return 'radio';
      if (r.editable) return 'editable';
      return 'unsupported';
  }
}

export function kindNameOf(r: Pick<FieldReport, 'tag' | 'type' | 'role' | 'editable'>): string {
  switch (classifyControl(r)) {
    case 'select':
      return 'select';
    case 'check':
      return 'checkbox';
    case 'radio':
      return 'radio';
    case 'file':
      return 'file input';
    case 'editable':
      return 'editor';
    case 'datetime':
    case 'color':
    case 'range':
      return `${r.type} input`;
    case 'text':
      return r.tag === 'textarea' ? 'textarea' : 'textbox';
    case 'unsupported':
      return r.role ? `<${r.tag} role=${r.role}>` : `<${r.tag}>`;
  }
}

function alnum(s: string): string {
  return s.replace(/[^\p{L}\p{N}]/gu, '');
}

// Whether what a field holds matches what was put in it:
// exact (normalised whitespace, case-insensitive unless exactCase is set),
// reformatted (same letters and digits, e.g. a phone/card mask),
// contains (e.g. autocomplete suffix), empty, or mismatch.
export function compareValue(wanted: string, got: string | null | undefined, exactCase = false): ValueVerdict {
  const actual = got ?? '';
  if (!actual) return wanted === '' ? 'exact' : 'empty';
  if (actual === wanted) return 'exact';
  if (exactCase) return 'mismatch';
  const w = wanted.trim().replace(/\s+/g, ' ');
  const g = actual.trim().replace(/\s+/g, ' ');
  if (w.toLowerCase() === g.toLowerCase()) return 'exact';
  const wa = alnum(w);
  const ga = alnum(g);
  if (wa && wa.toLowerCase() === ga.toLowerCase()) return 'reformatted';
  if (w && g.toLowerCase().includes(w.toLowerCase())) return 'contains';
  return 'mismatch';
}

export function parseBoolean(v: string): boolean | null {
  switch (v.trim().toLowerCase()) {
    case 'true':
    case 'yes':
    case 'on':
    case 'checked':
    case '1':
    case 'check':
      return true;
    case 'false':
    case 'no':
    case 'off':
    case 'unchecked':
    case '0':
    case 'uncheck':
      return false;
    default:
      return null;
  }
}

export function isSimpleColor(v: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(v.trim());
}

export function numberOf(s: string | null | undefined): number | null {
  if (s === null || s === undefined) return null;
  const t = s.trim();
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(t)) return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}

export function near(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.max(Math.abs(a), Math.abs(b)));
}

function shown(value: string): string {
  const one = value.replace(/\r?\n/g, '\\n');
  return one.length <= SHOWN_VALUE_CHARS ? one : one.slice(0, SHOWN_VALUE_CHARS) + '...';
}

function words(s: string | undefined): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

// --- Form census (from Page.agentSettle { report: true, controls: true }) ---

export interface CensusLayer {
  kind: string;
  name: string;
  blocking: boolean;
  key: string;
}

export interface CensusControl {
  key: string;
  backendNodeId: number;
  frameId: string;
  kind: string;
  button: boolean;
  role: string;
  label: string;
  disabled: boolean;
  readonly: boolean;
  required: boolean;
  secret: boolean;
  layer?: number;
  invalid: string[];
  error: string;
}

export interface CensusDiff {
  addedFields: CensusControl[];
  addedButtons: CensusControl[];
  removed: CensusControl[];
  remade: Map<string, CensusControl>;
  nowDisabled: CensusControl[];
}

function layerKey(l: { kind?: string; name?: string; blocking?: boolean }): string {
  return `${l.kind ?? ''}|${words(l.name)}|${l.blocking ? '1' : '0'}`;
}

export class FormCensus {
  readonly documentId: string;
  readonly rows: Map<string, CensusControl>;
  readonly layerOf: Map<string, string>;
  readonly layers: CensusLayer[];
  readonly cut: Set<string>;

  private constructor(
    documentId: string,
    rows: Map<string, CensusControl>,
    layerOf: Map<string, string>,
    layers: CensusLayer[],
    cut: Set<string>,
  ) {
    this.documentId = documentId;
    this.rows = rows;
    this.layerOf = layerOf;
    this.layers = layers;
    this.cut = cut;
  }

  static of(actionReport: any): FormCensus | null {
    if (!actionReport || typeof actionReport.documentId !== 'string' || !Array.isArray(actionReport.controls)) {
      return null;
    }
    const layers: CensusLayer[] = (actionReport.layers ?? []).map((l: any) => ({
      kind: String(l.kind ?? ''),
      name: String(l.name ?? ''),
      blocking: Boolean(l.blocking),
      key: layerKey(l),
    }));
    const rows = new Map<string, CensusControl>();
    const layerOf = new Map<string, string>();
    for (const raw of actionReport.controls) {
      const frameId = String(raw.localRootFrameId ?? raw.frameId ?? '');
      const backendNodeId = Number(raw.backendNodeId);
      if (!frameId || !Number.isFinite(backendNodeId)) continue;
      const key = `${frameId}:${backendNodeId}`;
      if (rows.has(key)) continue;
      const ctrl: CensusControl = {
        key,
        backendNodeId,
        frameId,
        kind: String(raw.kind ?? 'field'),
        button: raw.kind === 'button',
        role: String(raw.role ?? ''),
        label: String(raw.label ?? ''),
        disabled: Boolean(raw.disabled),
        readonly: Boolean(raw.readonly),
        required: Boolean(raw.required),
        secret: Boolean(raw.secret),
        ...(typeof raw.layer === 'number' ? { layer: raw.layer } : {}),
        invalid: Array.isArray(raw.invalid) ? raw.invalid.map(String) : [],
        error: typeof raw.error === 'string' ? raw.error : '',
      };
      rows.set(key, ctrl);
      if (ctrl.layer !== undefined && ctrl.layer >= 0 && ctrl.layer < layers.length) {
        layerOf.set(key, layers[ctrl.layer].key);
      }
    }
    const cut = new Set<string>(Array.isArray(actionReport.controlsCut) ? actionReport.controlsCut.map(String) : []);
    return new FormCensus(actionReport.documentId, rows, layerOf, layers, cut);
  }

  byKey(key: string | null | undefined): CensusControl | null {
    return key ? (this.rows.get(key) ?? null) : null;
  }

  layerKeys(): Set<string> {
    return new Set(this.layers.map((l) => l.key));
  }

  fieldFrames(): Set<string> {
    const out = new Set<string>();
    for (const c of this.rows.values()) {
      if (!c.button) out.add(c.frameId);
    }
    return out;
  }

  knows(frameId: string): boolean {
    return !this.cut.has(frameId);
  }

  counts(c: CensusControl, openAtStart: Set<string>): boolean {
    const layer = this.layerOf.get(c.key);
    return layer === undefined || openAtStart.has(layer);
  }

  fieldsOutside(watched: Set<string>, openAtStart: Set<string>, first: FormCensus): CensusControl[] {
    const out: CensusControl[] = [];
    for (const c of this.rows.values()) {
      if (!c.button && !watched.has(c.frameId) && this.counts(c, openAtStart) && first.knows(c.frameId)) {
        out.push(c);
      }
    }
    return out;
  }
}

export function diffCensus(
  before: FormCensus,
  after: FormCensus,
  openAtStart: Set<string>,
  watched: Set<string>,
): CensusDiff {
  const gone: CensusControl[] = [];
  const nowDisabled: CensusControl[] = [];
  for (const c of before.rows.values()) {
    if (!watched.has(c.frameId)) continue;
    const now = after.rows.get(c.key);
    if (!now) {
      if (after.knows(c.frameId)) gone.push(c);
    } else if (now.disabled && !c.disabled) {
      nowDisabled.push(now);
    }
  }
  const appeared: CensusControl[] = [];
  for (const c of after.rows.values()) {
    if (watched.has(c.frameId) && !before.rows.has(c.key) && before.knows(c.frameId)) {
      appeared.push(c);
    }
  }
  const remade = new Map<string, CensusControl>();
  const removed: CensusControl[] = [];
  const taken = new Set<CensusControl>();
  for (const old of gone) {
    let twin: CensusControl | null = null;
    let alike = 0;
    const label = words(old.label);
    for (const fresh of appeared) {
      if (
        label &&
        fresh.button === old.button &&
        fresh.frameId === old.frameId &&
        fresh.role === old.role &&
        label === words(fresh.label) &&
        !taken.has(fresh)
      ) {
        twin = fresh;
        alike++;
      }
    }
    if (alike === 1 && twin) {
      taken.add(twin);
      if (before.counts(old, openAtStart)) remade.set(old.key, twin);
    } else if (before.counts(old, openAtStart)) {
      removed.push(old);
    }
  }
  const addedFields: CensusControl[] = [];
  const addedButtons: CensusControl[] = [];
  for (const fresh of appeared) {
    if (taken.has(fresh) || !after.counts(fresh, openAtStart)) continue;
    if (fresh.button) addedButtons.push(fresh);
    else addedFields.push(fresh);
  }
  return { addedFields, addedButtons, removed, remade, nowDisabled };
}

export function describeControls(controls: CensusControl[]): string {
  const parts: string[] = [];
  for (let i = 0; i < controls.length; i++) {
    if (i === 6) {
      parts.push(`and ${controls.length - 6} more`);
      break;
    }
    const c = controls[i];
    const named = c.label.trim() ? `${c.role} "${clip(c.label, 60)}"` : c.role || 'control';
    parts.push(c.required ? `${named} (required)` : named);
  }
  return parts.join(', ');
}

function stopsFill(l: CensusLayer): boolean {
  return l.kind === 'dialog' || l.kind === 'alert' || l.blocking;
}

function aLayer(l: CensusLayer): string {
  const kind = l.kind.trim() || 'layer';
  const article = /^[aeiou]/i.test(kind) ? 'an ' : 'a ';
  return `${article}${kind}${l.name.trim() ? ` "${clip(l.name, 60)}"` : ''}`;
}

// --- Isolated-world DOM node inspection ------------------------------------

const RETARGET_FN = `function() {
  return this && this.tagName === 'LABEL' && this.control ? this.control : this;
}`;

const REPORT_FN = `function() {
  const el = this;
  const doc = el.ownerDocument || document;
  let a = doc.activeElement;
  for (let g = 0; a && g < 40; g++) {
    if (a.shadowRoot && a.shadowRoot.activeElement) { a = a.shadowRoot.activeElement; continue; }
    break;
  }
  let ra = null;
  try {
    const rn = el.getRootNode ? el.getRootNode() : null;
    if (rn && rn !== doc) ra = rn.activeElement;
  } catch (e) {}
  const holds = (x) => !!(x && (x === el || (el.contains && el.contains(x))));
  const focused = holds(a) || holds(ra);
  const tag = el.tagName ? el.tagName.toLowerCase() : '';
  const type = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : '';
  const role = el.getAttribute ? (el.getAttribute('role') || '') : '';
  const editable = !!el.isContentEditable;
  let value = null;
  if (typeof el.value === 'string') value = el.value;
  else if (editable) value = String(el.innerText || el.textContent || '');
  let checked = null;
  if (tag === 'input' && (type === 'checkbox' || type === 'radio')) checked = !!el.checked;
  else {
    const ac = el.getAttribute ? el.getAttribute('aria-checked') : null;
    if (ac !== null && ac !== undefined) checked = (ac === 'true');
  }
  let selected = null;
  const options = [];
  if (tag === 'select') {
    const o = el.options[el.selectedIndex];
    selected = o ? String(o.textContent || '').trim() : '';
    for (let i = 0; i < el.options.length && i < 40; i++) {
      options.push(String(el.options[i].textContent || '').trim() || el.options[i].value);
    }
  }
  const tx = (n) => String((n && n.textContent) || '').replace(/\\s+/g, ' ').trim();
  let label = '';
  try {
    if (el.labels && el.labels.length) label = tx(el.labels[0]);
    if (!label) label = el.getAttribute('aria-label') || '';
    if (!label) {
      const lb = el.getAttribute('aria-labelledby');
      if (lb) label = lb.split(/\\s+/).map((i) => tx(doc.getElementById(i))).join(' ');
    }
    if (!label) label = el.getAttribute('placeholder') || el.getAttribute('title') || '';
    if (!label && el.getAttribute('name')) label = '(name: ' + el.getAttribute('name') + ')';
    if (!label && el.id) label = '(id: ' + el.id + ')';
  } catch (e) {}
  label = String(label).replace(/\\s+/g, ' ').trim().slice(0, 80);
  let active = '';
  try {
    if (a && a !== el) {
      active = (a.tagName || '').toLowerCase();
      if (a.id) active += '#' + a.id;
    }
  } catch (e) {}
  return {
    tag, type, role, editable, focused, active, value, checked,
    disabled: !!(el.disabled || (el.getAttribute && el.getAttribute('aria-disabled') === 'true')),
    readonly: !!(el.readOnly || (el.getAttribute && el.getAttribute('aria-readonly') === 'true')),
    invalid: (el.getAttribute && el.getAttribute('aria-invalid') === 'true') || !!(el.validity && !el.validity.valid && value),
    selected, options, label,
  };
}`;

class DialogOpened extends Error {
  constructor(readonly dialog: Dialog) {
    super(dialog.message);
  }
}

async function readControl(
  tab: Tab,
  target: { backendNodeId: number; frameId: string },
): Promise<{ report: FieldReport; controlNodeId: number } | null> {
  const dlg = openDialog(tab);
  if (dlg) throw new DialogOpened(dlg);
  const res = await tab.untilDialog(
    withSession(tab, target.frameId, async (send) => {
      let contextId: number;
      if (target.frameId === tab.targetId) {
        contextId = await worldOf(tab);
      } else {
        const w = await send('Page.createIsolatedWorld', { frameId: target.frameId, worldName: 'chromaphore' });
        contextId = w.executionContextId;
      }
      const resolved = await send('DOM.resolveNode', {
        backendNodeId: target.backendNodeId,
        executionContextId: contextId,
      }).catch(() => null);
      const rawObjectId: string | undefined = resolved?.object?.objectId;
      if (!rawObjectId) return null;
      let controlObjectId: string | undefined;
      try {
        const retargeted = await send('Runtime.callFunctionOn', {
          objectId: rawObjectId,
          functionDeclaration: RETARGET_FN,
          returnByValue: false,
        });
        controlObjectId = retargeted?.result?.objectId ?? rawObjectId;
        let controlNodeId = target.backendNodeId;
        if (controlObjectId !== rawObjectId) {
          const desc = await send('DOM.describeNode', { objectId: controlObjectId }).catch(() => null);
          if (typeof desc?.node?.backendNodeId === 'number') controlNodeId = desc.node.backendNodeId;
        }
        const rep = await send('Runtime.callFunctionOn', {
          objectId: controlObjectId,
          functionDeclaration: REPORT_FN,
          returnByValue: true,
        });
        if (rep?.exceptionDetails || !rep?.result?.value) return null;
        return { report: rep.result.value as FieldReport, controlNodeId };
      } finally {
        if (controlObjectId && controlObjectId !== rawObjectId) {
          send('Runtime.releaseObject', { objectId: controlObjectId }).catch(() => {});
        }
        send('Runtime.releaseObject', { objectId: rawObjectId }).catch(() => {});
      }
    }),
  );
  if (res === 'dialog') throw new DialogOpened(openDialog(tab)!);
  return res;
}

// --- Per-target state & execution -------------------------------------------

class FieldFailed extends Error {}

interface FormTarget {
  field: ValidatedField;
  target: Target;
  shownName: string;
  control: CensusControl | null;
  rebound: boolean;
  controlNodeId: number;
  report: FieldReport | null;
  kind: FieldKind | null;
  markedInvalid: boolean;
  wanted: string | null;
  wantedChecked: boolean | null;
  line: string | null;
  notes: string[];
  filled: boolean;
}

function displayOf(t: FormTarget): string {
  const name = t.report?.label || t.shownName || t.control?.label || '';
  if (!name) return t.field.id;
  return name.startsWith('(') ? `${t.field.id} ${name}` : `${t.field.id} "${clip(name, 60)}"`;
}

function isSensitive(t: FormTarget): boolean {
  return Boolean(t.control?.secret || t.report?.type === 'password');
}

export function navigatedIn(outcome: any): string | null {
  for (const ev of outcome?.events ?? []) {
    if (
      ev?.kind === 'navigation' &&
      ev.mainFrame !== false &&
      !ev.sameDocument &&
      !ev.isDownload &&
      !ev.startedBeforeAction &&
      (ev.state === 'started' || ev.state === 'committed')
    ) {
      return typeof ev.url === 'string' ? clip(ev.url, 120) : '';
    }
  }
  return null;
}

function openDialog(tab: Tab): Dialog | null {
  return tab.dialog;
}

function invalidNote(t: FormTarget, row: CensusControl | null): string | null {
  if (!t.filled) return null;
  if (!row) return t.markedInvalid ? 'The page marks it invalid.' : null;
  if (!row.invalid.length) return null;
  const err = row.error.trim();
  return `The page marks it invalid${!err || isSensitive(t) ? '.' : `: "${clip(err, 100)}".`}`;
}

async function settleCensus(
  tab: Tab,
  armId: number | undefined,
  opts: { quietMs?: number; capMs?: number; controls?: boolean; report?: boolean },
): Promise<any | null> {
  const wantReport = opts.report !== false;
  const call = (useArm: number | undefined) =>
    onActivePage(() =>
      tab.send(
        'Page.agentSettle',
        {
          ...(useArm !== undefined ? { armId: useArm } : {}),
          ...(opts.quietMs !== undefined ? { quietMs: opts.quietMs } : {}),
          ...(opts.capMs !== undefined ? { capMs: opts.capMs } : {}),
          ...(wantReport ? { report: true } : {}),
          ...(wantReport && opts.controls ? { controls: true } : {}),
        },
        30_000,
      ),
    );
  const work = (async () => {
    try {
      const r = await call(armId);
      if (wantReport && armId !== undefined && !r?.actionReport) {
        return await call(undefined);
      }
      return r;
    } catch (e) {
      if (armId !== undefined && e instanceof CdpError && /current action/.test(e.message)) {
        try {
          return await call(undefined);
        } catch {
          return null;
        }
      }
      return null;
    }
  })();
  const res = await tab.untilDialog(work);
  if (res === 'dialog') throw new DialogOpened(openDialog(tab)!);
  return res;
}

// --- Fill routines by control kind ------------------------------------------

interface ActionTracker {
  lastOutcome: any;
  record(r: any): void;
  clearArm(): void;
}

async function clickTarget(
  tab: Tab,
  actTarget: Target,
  t: FormTarget,
  popup: string | null,
  tracker: ActionTracker,
): Promise<void> {
  const sendMove = async () => {
    const res = await tab.untilDialog(moveTo(tab, actTarget, { action: 'click' }));
    if (res === 'dialog') throw new DialogOpened(openDialog(tab)!);
    return res;
  };
  let r = await sendMove();
  tracker.record(r);
  if (openDialog(tab)) throw new DialogOpened(openDialog(tab)!);
  if (r.outcome === 'clicked') return;
  if (r.outcome === 'covered' && popup) {
    const esc = await tab.send('Input.dispatchKeyChord', { modifiers: 0, key: 'Escape' });
    tracker.record(esc);
    if (openDialog(tab)) throw new DialogOpened(openDialog(tab)!);
    await settleCensus(tab, esc.actionOutcome?.actionId, { quietMs: 100, capMs: 600, report: false, controls: false });
    r = await sendMove();
    tracker.record(r);
    if (openDialog(tab)) throw new DialogOpened(openDialog(tab)!);
    if (r.outcome === 'clicked') {
      if (!t.notes.includes(popup)) t.notes.push(popup);
      return;
    }
  }
  throw new FieldFailed(refusal('click', actTarget, r).replace(/^Did not click [^:]+: /, ''));
}

async function clickToFocus(
  tab: Tab,
  t: FormTarget,
  popup: string | null,
  tracker: ActionTracker,
  preferControl = false,
): Promise<void> {
  // Click what the agent named (e.g. a <label> wrapping a visually hidden custom
  // checkbox/radio) unless explicitly falling back to the underlying control.
  const actTarget: Target = preferControl
    ? { backendNodeId: t.controlNodeId, frameId: t.target.frameId, label: t.field.id }
    : t.target;
  return clickTarget(tab, actTarget, t, popup, tracker);
}

function editableTextEmpty(s: string): boolean {
  return s.replace(/[\r\n\u200B]/g, '').trim() === '';
}

async function fillText(
  tab: Tab,
  t: FormTarget,
  r: FieldReport,
  kind: 'text' | 'editable',
  exact: boolean,
  popup: string | null,
  tracker: ActionTracker,
  signal?: AbortSignal,
): Promise<void> {
  const value = t.field.value;
  const multiline = /[\r\n]/.test(value);
  if (multiline && r.tag === 'input') {
    throw new FieldFailed(
      'it is a single-line field and the value has a line break, which Enter would turn into a form submit. Remove the break, or this is a job for a textarea.',
    );
  }
  if (r.disabled) throw new FieldFailed('it is disabled.');
  if (r.readonly) throw new FieldFailed('it is read-only.');

  await clickToFocus(tab, t, popup, tracker, false);
  let focused = (await readControl(tab, { backendNodeId: t.controlNodeId, frameId: t.target.frameId }))?.report ?? null;
  if (!focused) throw new FieldFailed('it could not be read after clicking.');
  if (!focused.focused) {
    await clickToFocus(tab, t, popup, tracker, t.target.backendNodeId !== t.controlNodeId);
    focused = (await readControl(tab, { backendNodeId: t.controlNodeId, frameId: t.target.frameId }))?.report ?? null;
    if (!focused || !focused.focused) {
      throw new FieldFailed(
        `it did not take focus when clicked${focused?.active ? `; focus is on <${focused.active}>.` : '.'}`,
      );
    }
  }

  const rawExisting = focused.value ?? '';
  const isEmptyBefore = kind === 'editable' ? editableTextEmpty(rawExisting) : rawExisting === '';
  if (value === '') {
    if (isEmptyBefore) {
      t.wanted = '';
      t.line = 'already empty, left alone.';
      return;
    }
    const sel = await tab.send('Input.dispatchKeyChord', { modifiers: CTRL, key: 'a' });
    tracker.record(sel);
    if (openDialog(tab)) throw new DialogOpened(openDialog(tab)!);
    const del = await tab.send('Input.dispatchKeyChord', { modifiers: 0, key: 'Backspace' });
    tracker.record(del);
    if (openDialog(tab)) throw new DialogOpened(openDialog(tab)!);
    const after = (await readControl(tab, { backendNodeId: t.controlNodeId, frameId: t.target.frameId }))?.report;
    const got = after?.value ?? '';
    const isEmptyAfter = kind === 'editable' ? editableTextEmpty(got) : got === '';
    if (!isEmptyAfter) {
      throw new FieldFailed(
        `tried to clear it, but it still reads ${isSensitive(t) ? 'something else' : `"${shown(got)}"`}.`,
      );
    }
    t.wanted = '';
    t.line = 'cleared, verified.';
    return;
  }

  let usePaste =
    t.field.how === 'paste' || (t.field.how === 'auto' && (value.length > PASTE_ABOVE_CHARS || multiline));

  if (!isEmptyBefore && !usePaste) {
    const sel = await tab.send('Input.dispatchKeyChord', { modifiers: CTRL, key: 'a' });
    tracker.record(sel);
    if (openDialog(tab)) throw new DialogOpened(openDialog(tab)!);
    const del = await tab.send('Input.dispatchKeyChord', { modifiers: 0, key: 'Backspace' });
    tracker.record(del);
    if (openDialog(tab)) throw new DialogOpened(openDialog(tab)!);
    const cleared = (await readControl(tab, { backendNodeId: t.controlNodeId, frameId: t.target.frameId }))?.report;
    const left = cleared?.value ?? '';
    const leftEmpty = kind === 'editable' ? editableTextEmpty(left) : left === '';
    if (!leftEmpty && !isSensitive(t)) {
      t.notes.push(`It kept "${shown(left)}" after clearing.`);
    }
  }

  let corrected = 0;
  if (usePaste) {
    const sel = await tab.send('Input.dispatchKeyChord', { modifiers: CTRL, key: 'a' });
    tracker.record(sel);
    if (openDialog(tab)) throw new DialogOpened(openDialog(tab)!);
    const p = await tab.send('Input.dispatchPaste', { text: value, readBack: true }, 30_000);
    tracker.record(p);
    if (openDialog(tab)) throw new DialogOpened(openDialog(tab)!);
  } else {
    // On newer browsers, watch focus through the typing session so an
    // auto-advancing field or popup cannot steal the remaining keystrokes.
    let watchField: { backendNodeId: number; frameId: string } | undefined;
    if (tab.browser.modern) {
      const ff = await tab.untilDialog(tab.send('Input.readFocusedField').catch(() => null));
      if (ff === 'dialog') throw new DialogOpened(openDialog(tab)!);
      if (ff && ff.kind !== 'none' && ff.backendNodeId === t.controlNodeId && ff.frameId) {
        watchField = { backendNodeId: ff.backendNodeId, frameId: ff.frameId };
      }
    }
    const typos = exact ? 0 : 0.015;
    const k = await cancellable(
      tab,
      signal,
      tab.send(
        'Input.dispatchKeystrokes',
        {
          text: value,
          keystrokeDelayMin: 60,
          keystrokeDelayMax: 260,
          speedMultiplier: FAMILIAR_TYPING_SPEED,
          thinkingPauseProbability: 0.02,
          thinkingPauseMin: 300,
          thinkingPauseMax: 800,
          typoProbability: typos,
          ...(tab.browser.modern && exact ? { typosAllowed: false } : {}),
          ...(watchField ? { expectField: watchField, stopWhenFocusLeaves: true } : {}),
          ...(typos ? { noTypos: NO_TYPOS } : {}),
          readBack: true,
        },
        30_000 + value.length * 1_000,
      ),
    );
    tracker.record(k);
    if (openDialog(tab)) throw new DialogOpened(openDialog(tab)!);
    if (signal?.aborted) throw new FieldFailed('cancelled while typing.');
    if (k.stopped === 'focus') {
      throw new FieldFailed('focus left the field while typing; stopped so keys would not land in another field.');
    }
    corrected = Number(k.typosCorrected ?? 0);
  }

  const exactCase = r.type === 'password';
  let after = (await readControl(tab, { backendNodeId: t.controlNodeId, frameId: t.target.frameId }))?.report ?? null;
  let got = after?.value ?? '';
  let verdict = compareValue(value, got, exactCase);

  if (verdict === 'empty' && !usePaste && kind === 'editable') {
    const p = await tab.send('Input.dispatchPaste', { text: value, readBack: true }, 30_000);
    tracker.record(p);
    if (openDialog(tab)) throw new DialogOpened(openDialog(tab)!);
    after = (await readControl(tab, { backendNodeId: t.controlNodeId, frameId: t.target.frameId }))?.report ?? null;
    got = after?.value ?? '';
    verdict = compareValue(value, got, exactCase);
    if (verdict !== 'empty' && verdict !== 'mismatch') usePaste = true;
  }

  const how =
    `${usePaste ? 'pasted' : 'typed'} ${value.length} chars` +
    (corrected > 0 ? ` (${corrected} ${corrected === 1 ? 'typo' : 'typos'} made and corrected on the way)` : '');

  switch (verdict) {
    case 'exact':
      t.line = `${how}, verified.`;
      break;
    case 'reformatted':
      t.line = `${how}; the field reformatted it${isSensitive(t) ? '.' : ` to "${shown(got)}".`}`;
      break;
    case 'contains':
      t.line = `${how}; the field now also holds other text${isSensitive(t) ? '.' : `: "${shown(got)}".`}`;
      break;
    case 'empty':
      throw new FieldFailed(
        `${how} but it is still empty: the keystrokes did not land. It may be a widget that wants a click on an option, or eval_js.`,
      );
    case 'mismatch':
      throw new FieldFailed(
        `${how} but it now reads ${isSensitive(t) ? 'something else.' : `"${shown(got)}" instead.`}` +
          (got.length < value.length ? ' It may have a length limit.' : ''),
      );
  }
  t.wanted = value;
}

async function fillSelect(
  tab: Tab,
  t: FormTarget,
  r: FieldReport,
  tracker: ActionTracker,
): Promise<void> {
  if (r.disabled) throw new FieldFailed('it is disabled.');
  const value = t.field.value;
  const res = await tab.untilDialog(
    withPointer(tab, (p) =>
      tab.send(
        'Input.selectOptions',
        { backendNodeId: t.controlNodeId, frameId: t.target.frameId, values: [value], ...p },
        70_000,
      ),
    ),
  );
  if (res === 'dialog') throw new DialogOpened(openDialog(tab)!);
  if (res.x !== undefined) tab.pointer = { x: res.x, y: res.y };
  tracker.record(res);
  if (openDialog(tab)) throw new DialogOpened(openDialog(tab)!);
  if (res.outcome !== 'picked' && res.outcome !== 'already') {
    const parts = [res.outcome, res.reason, res.hit && `at ${res.hit}`].filter(Boolean).join(', ');
    const missing = res.missing?.length ? ` No option for ${res.missing.map((v: string) => JSON.stringify(v)).join(', ')}.` : '';
    const options = res.options?.length
      ? ` Its options: ${res.options.join('; ')}${res.optionCount > res.options.length ? ' …' : ''}.`
      : '';
    throw new FieldFailed(`${parts}.${missing}${options}`);
  }
  const picked = (res.selected ?? []).map((o: any) => JSON.stringify(o.text)).join(', ') || 'nothing';
  t.wanted = res.selected?.[0]?.value ?? null;
  t.line = res.outcome === 'already' ? `already ${picked}, left alone.` : `selected ${picked} (by ${res.way}).`;
}

async function fillCheck(
  tab: Tab,
  t: FormTarget,
  r: FieldReport,
  kind: 'check' | 'radio',
  popup: string | null,
  tracker: ActionTracker,
): Promise<void> {
  const desired = parseBoolean(t.field.value);
  if (desired === null) {
    throw new FieldFailed(`it is a ${kindNameOf(r)}; give value "true" or "false".`);
  }
  if (kind === 'radio' && !desired) {
    throw new FieldFailed('a radio cannot be unchecked; choose another option in its group instead.');
  }
  if (r.disabled) throw new FieldFailed('it is disabled.');
  const current = r.checked === true;
  t.wantedChecked = desired;
  if (current === desired) {
    t.line = `already ${desired ? 'checked' : 'unchecked'}, left alone.`;
    return;
  }
  await clickToFocus(tab, t, popup, tracker, false);
  let after = (await readControl(tab, { backendNodeId: t.controlNodeId, frameId: t.target.frameId }))?.report;
  let now = after?.checked === true;
  if (now !== desired && t.target.backendNodeId !== t.controlNodeId) {
    await clickToFocus(tab, t, popup, tracker, true);
    after = (await readControl(tab, { backendNodeId: t.controlNodeId, frameId: t.target.frameId }))?.report;
    now = after?.checked === true;
  }
  if (now !== desired) {
    throw new FieldFailed(`it was clicked but still reads ${now ? 'checked' : 'unchecked'}.`);
  }
  t.line = desired ? 'checked.' : 'unchecked.';
}

async function fillDateTime(
  tab: Tab,
  t: FormTarget,
  r: FieldReport,
  tracker: ActionTracker,
): Promise<void> {
  if (r.disabled) throw new FieldFailed('it is disabled.');
  if (r.readonly) throw new FieldFailed('it is read-only.');
  const value = t.field.value;
  const res = await tab.untilDialog(
    withPointer(tab, (p) =>
      tab.send(
        'Input.fillDateTime',
        { backendNodeId: t.controlNodeId, frameId: t.target.frameId, value, ...p },
        70_000,
      ),
    ),
  );
  if (res === 'dialog') throw new DialogOpened(openDialog(tab)!);
  if (res.x !== undefined) tab.pointer = { x: res.x, y: res.y };
  tracker.record(res);
  if (openDialog(tab)) throw new DialogOpened(openDialog(tab)!);
  if (res.outcome !== 'filled' && res.outcome !== 'already') {
    const parts = [res.outcome, res.reason, res.part && `part ${res.part}`, res.hit && `at ${res.hit}`]
      .filter(Boolean)
      .join(', ');
    throw new FieldFailed(`${parts}.`);
  }
  const back = (await readControl(tab, { backendNodeId: t.controlNodeId, frameId: t.target.frameId }))?.report;
  const got = back?.value ?? '';
  if (back && got && got.toLowerCase() !== value.toLowerCase() && !got.toLowerCase().startsWith(value.toLowerCase() + ':')) {
    throw new FieldFailed(`typed "${value}" but it now reads "${shown(got)}".`);
  }
  t.wanted = got || value;
  t.line = res.outcome === 'already' ? `already "${value}", left alone.` : `typed "${value}" part by part, verified.`;
}

async function fillColor(
  tab: Tab,
  t: FormTarget,
  r: FieldReport,
  tracker: ActionTracker,
): Promise<void> {
  if (r.disabled) throw new FieldFailed('it is disabled.');
  const colour = t.field.value.trim();
  if (!isSimpleColor(colour)) {
    throw new FieldFailed(`"${t.field.value}" is not a colour as fill_form takes one: give it as #rrggbb, such as #3366cc.`);
  }
  const res = await tab.untilDialog(
    withPointer(tab, (p) =>
      tab.send(
        'Input.pickColor',
        { backendNodeId: t.controlNodeId, frameId: t.target.frameId, value: colour, ...p },
        70_000,
      ),
    ),
  );
  if (res === 'dialog') throw new DialogOpened(openDialog(tab)!);
  if (res.x !== undefined) tab.pointer = { x: res.x, y: res.y };
  tracker.record(res);
  if (openDialog(tab)) throw new DialogOpened(openDialog(tab)!);
  if (res.outcome !== 'picked' && res.outcome !== 'already') {
    const parts = [res.outcome, res.reason, res.hit && `at ${res.hit}`].filter(Boolean).join(', ');
    throw new FieldFailed(`${parts}.`);
  }
  const back = (await readControl(tab, { backendNodeId: t.controlNodeId, frameId: t.target.frameId }))?.report;
  const got = back?.value ?? '';
  if (back && got && got.toLowerCase() !== colour.toLowerCase()) {
    throw new FieldFailed(`picked "${colour}" but it now reads "${shown(got)}".`);
  }
  t.wanted = got || colour.toLowerCase();
  t.line = res.outcome === 'already' ? `already "${colour}", left alone.` : `picked "${colour}" in its colour picker, verified.`;
}

async function fillRange(
  tab: Tab,
  t: FormTarget,
  r: FieldReport,
  tracker: ActionTracker,
): Promise<void> {
  if (r.disabled) throw new FieldFailed('it is disabled.');
  const wanted = numberOf(t.field.value);
  if (wanted === null) {
    throw new FieldFailed(`"${t.field.value}" is not a number; a slider takes a number between its ends.`);
  }
  const was = numberOf(r.value);
  if (was !== null && near(was, wanted)) {
    t.wanted = r.value;
    t.line = `already "${t.field.value}", left alone.`;
    return;
  }
  const res = await tab.untilDialog(
    withPointer(tab, (p) =>
      tab.send(
        'Input.performDrag',
        { grabNodeId: t.controlNodeId, grabFrameId: t.target.frameId, value: wanted, ...p },
        130_000,
      ),
    ),
  );
  if (res === 'dialog') throw new DialogOpened(openDialog(tab)!);
  if (res.x !== undefined) tab.pointer = { x: res.x, y: res.y };
  tracker.record(res);
  const released = await releaseIfDown(tab, res);
  if (released) {
    t.notes.push(released);
    // releaseIfDown dispatched a newer input command, so the drag's armId is stale.
    tracker.clearArm();
  }
  if (openDialog(tab)) throw new DialogOpened(openDialog(tab)!);
  if (res.outcome !== 'released' && res.outcome !== 'dropped') {
    const why = res.reason ? `${res.outcome}, ${res.reason}` : res.outcome;
    throw new FieldFailed(`its thumb could not be dragged (${why}).`);
  }
  const back = (await readControl(tab, { backendNodeId: t.controlNodeId, frameId: t.target.frameId }))?.report;
  const got = back?.value ?? (res.valueAfter !== undefined ? String(res.valueAfter) : '');
  const reached = numberOf(got);
  if (reached === null) {
    throw new FieldFailed('its thumb was dragged, but it reads no number after. Call observe to see what it holds.');
  }
  t.wanted = got;
  if (near(reached, wanted)) {
    t.line = `dragged its thumb to "${t.field.value}", verified.`;
  } else if (typeof res.valueReached === 'number' && near(reached, res.valueReached)) {
    t.line = `dragged its thumb to "${got}", the nearest the slider takes to "${t.field.value}", verified.`;
  } else {
    throw new FieldFailed(
      `its thumb was dragged and let go, but it reads "${got}", not "${t.field.value}". Call observe to see what it holds.`,
    );
  }
}

// --- Entrypoint -------------------------------------------------------------

export async function fillForm(tab: Tab, opts: FillFormOptions): Promise<string> {
  assertNoDialog(tab);
  const fields = validateFields(opts.fields);
  const exact = opts.exact === true;

  // Resolve every target before touching the page so a bad/stale/covered id
  // refuses the whole call cleanly.
  const targets: FormTarget[] = [];
  for (const f of fields) {
    const t = await resolve(tab, f.id);
    const m = /^([a-z]+)(\d+)$/i.exec(f.id);
    const shownEntry = m ? pageOf(m[1].toLowerCase())?.shown.get(`a${m[2]}`) : undefined;
    targets.push({
      field: f,
      target: t,
      shownName: shownEntry?.name ?? '',
      control: null,
      rebound: false,
      controlNodeId: t.backendNodeId,
      report: null,
      kind: null,
      markedInvalid: false,
      wanted: null,
      wantedChecked: null,
      line: null,
      notes: [],
      filled: false,
    });
  }

  const started = Date.now();
  const pageNotes: string[] = [];

  // Baseline census via Page.agentSettle { report: true, controls: true }.
  let armId: number | undefined;
  try {
    const armed = await onActivePage(() => tab.send('Page.agentSettleArm'));
    armId = armed?.armId;
  } catch {
    armId = undefined;
  }
  const initialSettle = await settleCensus(tab, armId, { controls: true });
  let current = FormCensus.of(initialSettle?.actionReport);
  let watching = current !== null;
  const openAtStart = watching ? current!.layerKeys() : new Set<string>();
  const watched = new Set<string>([tab.targetId]);
  if (watching) {
    for (const f of current!.fieldFrames()) watched.add(f);
    for (const t of targets) {
      t.control = current!.byKey(`${t.target.frameId}:${t.target.backendNodeId}`);
    }
  } else {
    pageNotes.push(
      'The page could not be watched for changes while filling (the browser gave no census of its controls), so only each field\'s own read-back was checked.',
    );
  }
  const first = current;

  let structural = false;
  let appeared = false;
  let navigated = false;
  let popupOpen = false;
  let popupNamed: string | null = null;
  let popupKey: string | null = null;
  let stop: string | null = null;
  let stoppedAt = -1;
  let lastActionOutcome: any = undefined;

  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    if (opts.signal?.aborted) {
      stop = `Stopped before ${displayOf(t)}: cancelled while the form was being filled.`;
      stoppedAt = i;
      break;
    }
    const elapsedMs = Date.now() - started;
    if (elapsedMs > TIME_BUDGET_MS) {
      stop = `Stopped before ${displayOf(t)} to stay inside the call's time limit (${Math.round(elapsedMs / 1000)}s so far). Fill the rest in another call.`;
      stoppedAt = i;
      break;
    }
    const dlgBefore = openDialog(tab);
    if (dlgBefore) {
      structural = true;
      stop = `Stopped before ${displayOf(t)}: a ${dlgBefore.type} dialog opened (${JSON.stringify(dlgBefore.message)}).`;
      stoppedAt = i;
      break;
    }

    const popup =
      popupOpen && watching && popupKey && current!.layerKeys().has(popupKey)
        ? (popupNamed ?? 'A popup was covering it and was dismissed with Escape first.')
        : null;

    let fieldOutcome: any = undefined;
    let fieldActed = false;
    const tracker: ActionTracker = {
      lastOutcome: undefined,
      record(res: any) {
        fieldActed = true;
        if (res?.actionOutcome) {
          this.lastOutcome = res.actionOutcome;
          fieldOutcome = res.actionOutcome;
          lastActionOutcome = res.actionOutcome;
        }
      },
      clearArm() {
        fieldOutcome = undefined;
        lastActionOutcome = undefined;
      },
    };

    try {
      const hidden = await reveal(tab, t.target);
      if (hidden) {
        if (popup && /cannot be reached/.test(hidden)) {
          const esc = await tab.send('Input.dispatchKeyChord', { modifiers: 0, key: 'Escape' });
          tracker.record(esc);
          if (openDialog(tab)) throw new DialogOpened(openDialog(tab)!);
          await settleCensus(tab, esc.actionOutcome?.actionId, { quietMs: 100, capMs: 600, report: false, controls: false });
          const hidden2 = await reveal(tab, t.target);
          if (hidden2) throw new FieldFailed(hidden2);
          if (!t.notes.includes(popup)) t.notes.push(popup);
        } else {
          throw new FieldFailed(hidden);
        }
      }

      const inspected = await readControl(tab, t.target);
      if (!inspected) {
        throw new FieldFailed(
          t.target.frameId !== tab.targetId
            ? 'it is inside a cross-origin frame that fill_form could not read. Click it and type instead.'
            : 'it could not be read; it may have left the page.',
        );
      }
      t.controlNodeId = inspected.controlNodeId;
      t.report = inspected.report;
      const kind = classifyControl(inspected.report);
      t.kind = kind;

      switch (kind) {
        case 'unsupported':
          throw new FieldFailed(`it is a ${kindNameOf(inspected.report)}, not something fill_form can fill. Use click.`);
        case 'file':
          throw new FieldFailed('it is a file input; use upload.');
        case 'select':
          await fillSelect(tab, t, inspected.report, tracker);
          break;
        case 'check':
        case 'radio':
          await fillCheck(tab, t, inspected.report, kind, popup, tracker);
          break;
        case 'datetime':
          await fillDateTime(tab, t, inspected.report, tracker);
          break;
        case 'color':
          await fillColor(tab, t, inspected.report, tracker);
          break;
        case 'range':
          await fillRange(tab, t, inspected.report, tracker);
          break;
        case 'text':
        case 'editable':
          await fillText(tab, t, inspected.report, kind, exact, popup, tracker, opts.signal);
          break;
      }

      t.filled = true;
      const afterRead = (await readControl(tab, { backendNodeId: t.controlNodeId, frameId: t.target.frameId }))?.report;
      t.markedInvalid = Boolean(afterRead?.invalid);
    } catch (e) {
      if (e instanceof DialogOpened) {
        structural = true;
        const verb = t.filled ? `Filling ${displayOf(t)}` : `Stopped at ${displayOf(t)}:`;
        stop = `${verb} opened a ${e.dialog.type} dialog (${JSON.stringify(e.dialog.message)}).`;
        stoppedAt = t.filled ? i + 1 : i;
        break;
      }
      const msg =
        e instanceof FieldFailed
          ? e.message
          : e instanceof CdpError
            ? `${e.method} failed: ${e.message}`
            : e instanceof Error
              ? e.message
              : String(e);
      t.line = `not filled: ${msg}`;
      stop = `Stopped at ${displayOf(t)}.`;
      stoppedAt = i;
      break;
    }

    const movedTo = navigatedIn(fieldOutcome);
    if (movedTo !== null) {
      navigated = true;
      structural = true;
      stop = `Filling ${displayOf(t)} navigated the page${movedTo ? ` to ${movedTo}` : ''}.`;
      stoppedAt = i + 1;
      break;
    }
    const dlgAfter = openDialog(tab);
    if (dlgAfter) {
      structural = true;
      stop = `Filling ${displayOf(t)} opened a ${dlgAfter.type} dialog (${JSON.stringify(dlgAfter.message)}).`;
      stoppedAt = i + 1;
      break;
    }
    if (!watching) {
      const inv = invalidNote(t, null);
      if (inv) t.notes.push(inv);
      continue;
    }

    if (!fieldActed) continue;
    const fromId = typeof fieldOutcome?.actionId === 'number' ? fieldOutcome.actionId : undefined;

    let settled: any;
    try {
      settled = await settleCensus(tab, fromId, { quietMs: 250, capMs: 1500, controls: true });
    } catch (e) {
      if (e instanceof DialogOpened) {
        structural = true;
        stop = `Filling ${displayOf(t)} opened a ${e.dialog.type} dialog (${JSON.stringify(e.dialog.message)}).`;
        stoppedAt = i + 1;
        break;
      }
      throw e;
    }
    const rep = settled?.actionReport;
    if (rep?.navigated) {
      navigated = true;
      structural = true;
      stop = `Filling ${displayOf(t)} navigated the page.`;
      stoppedAt = i + 1;
      break;
    }
    const after = FormCensus.of(rep);
    if (!after) {
      watching = false;
      structural = true;
      pageNotes.push(`After ${displayOf(t)} the page could no longer be watched; it may have navigated.`);
      continue;
    }
    if (after.documentId !== current!.documentId) {
      navigated = true;
      structural = true;
      stop = `Filling ${displayOf(t)} navigated the page.`;
      stoppedAt = i + 1;
      break;
    }

    const diff = diffCensus(current!, after, openAtStart, watched);
    current = after;
    if (popupKey && !current.layerKeys().has(popupKey)) {
      popupOpen = false;
      popupKey = null;
      popupNamed = null;
    }

    let own = t.control ? after.byKey(t.control.key) : null;
    if (!own && t.control) {
      const twin = diff.remade.get(t.control.key) ?? null;
      if (twin) {
        own = twin;
        t.target = { backendNodeId: twin.backendNodeId, frameId: twin.frameId, label: t.field.id };
        t.controlNodeId = twin.backendNodeId;
      }
    }
    if (own) t.control = own;
    const inv = invalidNote(t, own);
    if (inv) t.notes.push(inv);

    let blockingDialog: CensusLayer | null = null;
    let notedPopup = false;
    for (const idx of rep.layersOpened ?? []) {
      const l = after.layers[idx];
      if (!l) continue;
      if (TRANSIENT_LAYERS.has(l.kind)) {
        popupOpen = true;
        if (!notedPopup) {
          t.notes.push(`A ${l.kind} opened.`);
          popupNamed = `The ${l.kind} opened by ${displayOf(t)} was covering it and was dismissed with Escape first.`;
          popupKey = l.key;
          notedPopup = true;
        }
      } else if (stopsFill(l)) {
        blockingDialog = l;
        break;
      }
    }
    if (blockingDialog) {
      structural = true;
      stop = `Filling ${displayOf(t)} opened ${aLayer(blockingDialog)}.`;
      stoppedAt = i + 1;
      break;
    }
    if (diff.addedFields.length > 0) {
      structural = true;
      stop = `Filling ${displayOf(t)} added ${diff.addedFields.length} new field${diff.addedFields.length === 1 ? '' : 's'}: ${describeControls(diff.addedFields)}.`;
      stoppedAt = i + 1;
      break;
    }

    for (let j = i + 1; j < targets.length && !stop; j++) {
      const later = targets[j];
      if (!later.control) continue;
      const now = after.byKey(later.control.key);
      if (!now && !after.knows(later.control.frameId)) continue;
      if (!now) {
        const twin = diff.remade.get(later.control.key);
        if (twin && twin.frameId === later.target.frameId) {
          later.control = twin;
          later.target = { backendNodeId: twin.backendNodeId, frameId: twin.frameId, label: later.field.id };
          later.controlNodeId = twin.backendNodeId;
          later.rebound = true;
          later.notes.push(
            `It was re-created when ${t.field.id} was filled and found again by its label; its old id is gone.`,
          );
          structural = true;
        } else {
          structural = true;
          stop = `Filling ${displayOf(t)} removed ${displayOf(later)} from the page.`;
          stoppedAt = i + 1;
        }
      } else if (now.disabled && !later.control.disabled) {
        structural = true;
        stop = `Filling ${displayOf(t)} disabled ${displayOf(later)}.`;
        stoppedAt = i + 1;
      } else {
        later.control = now;
      }
    }
    if (stop) break;

    if (diff.remade.size > 0) structural = true;
    if (diff.removed.length > 0) {
      structural = true;
      t.notes.push(`It removed ${describeControls(diff.removed)} from the page.`);
    }
    if (diff.addedButtons.length > 0) {
      t.notes.push(`It made ${describeControls(diff.addedButtons)} appear.`);
      appeared = true;
    }
  }

  // Dismiss any transient popup still open at the end, then verify filled values did not drift.
  const drift: string[] = [];
  let fin: FormCensus | null = null;
  let finRep: any = null;
  if (!navigated && !openDialog(tab) && !opts.signal?.aborted && popupOpen && watching && current) {
    const open = [...current.layers].reverse().find((l) => TRANSIENT_LAYERS.has(l.kind) && !openAtStart.has(l.key));
    if (open) {
      const esc = await tab.send('Input.dispatchKeyChord', { modifiers: 0, key: 'Escape' });
      if (esc?.actionOutcome) lastActionOutcome = esc.actionOutcome;
      pageNotes.push(`A ${open.kind} was still open at the end and was dismissed with Escape.`);
      try {
        const finSettled = await settleCensus(tab, esc?.actionOutcome?.actionId, {
          quietMs: 250,
          capMs: 1500,
          controls: true,
        });
        finRep = finSettled?.actionReport;
        fin = FormCensus.of(finRep);
      } catch (e) {
        if (!(e instanceof DialogOpened)) throw e;
      }
      const movedTo = navigatedIn(esc?.actionOutcome);
      if (movedTo !== null || finRep?.navigated) {
        navigated = true;
        structural = true;
        pageNotes.push(`After the last field the page navigated${movedTo ? ` to ${movedTo}` : ''}.`);
      }
    }
  }

  if (!navigated && !openDialog(tab) && !opts.signal?.aborted) {
    for (const t of targets) {
      if (!t.filled) continue;
      let now: FieldReport | null = null;
      try {
        now = (await readControl(tab, { backendNodeId: t.controlNodeId, frameId: t.target.frameId }))?.report ?? null;
      } catch (e) {
        if (e instanceof DialogOpened) break;
        throw e;
      }
      if (!now) {
        drift.push(`${displayOf(t)} could not be re-read afterwards; the node may have been replaced.`);
        structural = true;
        continue;
      }
      if (t.wantedChecked !== null) {
        if (now.checked !== null && now.checked !== t.wantedChecked) {
          drift.push(`${displayOf(t)} is ${now.checked ? 'checked' : 'unchecked'} again after the other fields were filled.`);
        }
      } else if (t.wanted !== null) {
        const got = now.value ?? '';
        const strictKind = t.kind === 'select' || t.kind === 'datetime' || t.kind === 'color';
        if (t.kind === 'range') {
          const a = numberOf(t.wanted);
          const b = numberOf(got);
          if (a !== null && (b === null || !near(a, b))) {
            drift.push(`${displayOf(t)} no longer holds what was put in it; it now reads "${shown(got)}".`);
          }
        } else if (strictKind) {
          const same = t.kind === 'color' ? got.toLowerCase() === t.wanted.toLowerCase() : got === t.wanted;
          if (!got && t.wanted) {
            drift.push(`${displayOf(t)} is empty again after the other fields were filled.`);
          } else if (!same) {
            drift.push(`${displayOf(t)} no longer holds what was put in it; it now reads "${shown(got)}".`);
          }
        } else {
          const v = compareValue(t.wanted, got, t.report?.type === 'password');
          if (v === 'empty') {
            drift.push(`${displayOf(t)} is empty again after the other fields were filled.`);
          } else if (v === 'mismatch') {
            drift.push(
              `${displayOf(t)} no longer holds what was put in it${isSensitive(t) ? '.' : `; it now reads "${shown(got)}".`}`,
            );
          }
        }
      }
    }
    if (fin && current && fin.documentId !== current.documentId) {
      navigated = true;
      structural = true;
      pageNotes.push('After the last field the page navigated.');
    } else if (fin && current) {
      const d = diffCensus(current, fin, openAtStart, watched);
      const what: string[] = [];
      if (d.addedFields.length) what.push(`added ${describeControls(d.addedFields)}`);
      if (d.removed.length) what.push(`removed ${describeControls(d.removed)}`);
      for (const idx of finRep?.layersOpened ?? []) {
        const l = fin.layers[idx];
        if (l && !TRANSIENT_LAYERS.has(l.kind) && stopsFill(l)) {
          what.push(`opened ${aLayer(l)}`);
          break;
        }
      }
      if (d.remade.size) what.push(`re-rendered ${d.remade.size} field${d.remade.size === 1 ? '' : 's'}`);
      if (d.nowDisabled.length) what.push(`disabled ${describeControls(d.nowDisabled)}`);
      if (what.length) {
        structural = true;
        pageNotes.push(`After the last field the page ${what.join(', ')}.`);
      }
    }
    const last = fin ?? current;
    if (watching && !navigated && last && first) {
      const outside = last.fieldsOutside(watched, openAtStart, first);
      if (outside.length) {
        appeared = true;
        const one = outside.length === 1;
        pageNotes.push(
          `${one ? 'A field came up' : 'Fields came up'} in a frame that had none when the fill began: ${describeControls(outside)} - observe for ${one ? 'its id.' : 'their ids.'}`,
        );
      }
    }
  }

  // Build the summary lines.
  const filledCount = targets.filter((t) => t.filled).length;
  const said: string[] = [
    `Filled ${filledCount} of ${targets.length} field${targets.length === 1 ? '' : 's'}${stop ? ', then stopped.' : '.'}`,
  ];
  for (const t of targets) {
    if (!t.line) continue;
    const kindTag = t.report && t.filled ? ` (${kindNameOf(t.report)})` : '';
    const extra = t.notes.length ? ` ${t.notes.join(' ')}` : '';
    said.push(`  ${displayOf(t)}${kindTag}: ${t.line}${extra}`);
  }
  if (stop) {
    const untouched = targets
      .slice(Math.max(stoppedAt, 0))
      .filter((t) => !t.filled && !t.line)
      .map(displayOf);
    said.push(`${stop}${untouched.length ? ` Not touched: ${untouched.join(', ')}.` : ''}`);
  }
  said.push(...drift, ...pageNotes);
  if (navigated) {
    said.push('The page navigated during the fill: observe before acting.');
  } else if (structural && !watching) {
    said.push('Observe before acting: the page was not watched to the end of the fill.');
  } else if (structural) {
    said.push('The form changed shape: the ids of what is still there still work; observe for what appeared or went.');
  } else if (watching) {
    said.push(
      appeared
        ? 'Nothing you were given went; observe for the ids of what appeared.'
        : 'Nothing new appeared and nothing you were given went.',
    );
  }

  if (opts.signal?.aborted) {
    return said.join('\n');
  }

  if (filledCount === 0 && stop) {
    throw new ToolError(said.join('\n'));
  }

  const outcome = lastActionOutcome ? { actionId: lastActionOutcome.actionId } : undefined;
  return afterAction(tab, said, outcome, opts.after, targets.filter((t) => t.filled).map((t) => t.field.id));
}
