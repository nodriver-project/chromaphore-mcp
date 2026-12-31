---
name: browser
description: How to drive the Chromaphore browser tools well — testing or debugging a web app, reproducing a bug with real input, checking a page as a visitor sees it, or reading a site through a real browser. Load before the first browser_open in a task.
---

# Driving the Chromaphore browser

The browser tools act like a person at a real browser: the pointer travels to what it clicks, the wheel scrolls, keys are typed at a human pace. Pages see trusted input and an ordinary Chrome. That makes the tools right for reproducing what users hit; it also means actions take human time (a click about a second, typing about six characters a second).

## The loop

1. `browser_open` with the `url` to start on. Pick `headless: true` for background checks the user does not need to watch; leave it off when they want to see the browser, or when a site behaves differently without a window. On a browser newer than release 2.1.0 the window opens behind the user's windows without taking the focus; they bring it forward from the taskbar. Pass `extensions` (unpacked folders with `manifest.json`) to load Chrome extensions for that launch, and `software_playready_sites` to enable software-secure PlayReady (SL2000) on extra hosts (such as `["peacocktv.com"]`).
2. Act with `click`, `type`, `fill_form`, `press`, `scroll`, `hover`, `navigate`. Each waits until the page has settled and answers with what changed (`after: "changes"` by default): `+` lines appeared, `-` lines went, `~` lines changed (a value, a name, a state), plus focus, URL, scroll and announcements. Pass `after: "none"` when you will not read the page (a step of a routine, several actions in a row): the quickest answer, with the element changes counted instead of listed, and layers, focus, address, scroll, announcements and canvas/editor lines as always. It takes no picture, so it has no `snapshot_id`: call `observe` before a `view`. It tells a new name of the element it acted on (`a4 now reads "Copied!"`); any other element that has a new name is refused once, with that name; the next `"changes"` tells everything since the last listing you were given, or gives the whole page after three or more light answers. Pass `after: "full"` to get the whole page listing in the same call. That is usually all you need to plan the next step.
3. Call `observe` when you need the whole page again (after several changes, or a page you have not listed yet). Call `view` with a `snapshot_id` only when text is not enough: layout, images, colours, a canvas. It costs about 1,500 tokens.
4. When something takes longer than an action waits (a slow search, a payment, a spinner), call `observe` with `until` instead of observing again and again: `{"text": "Thank you"}`, `{"selector": "#results li"}` or `{"xpath": "//tr[3]"}` (with `state`: `visible` by default, `attached`, `box` or `hidden`; with `frame`, an iframe's id), `{"gone": "a12"}`, `{"appeared": true}`, `{"url_changed": true}`, `{"url_contains": "/done"}`, `{"new_tab": true}`. With several, any one ends the wait. It waits 10 s unless `timeout_ms` says otherwise (50,000 at most), then lists the page; one that runs out is an error that says what was there instead. `url_changed` and `new_tab` mean an address or a tab no answer has told you of yet, `appeared` more than at this call. An answer names each tab the page opened (`A new tab opened: t2`): go to it with `tab_select`. The page works an XPath out again every 100 to 300 ms: keep it narrow.
5. `browser_close` when done. The profile stays on disk, unless it was `temp`.

Send calls whose targets you already know one after another without observing in between: an id from a page the tab has since left, or of an element that went, is refused with the reason rather than acting on the wrong element.

## Ids and the listing

Each line starts with an id like `a12`, then the role, the accessible name in quotes, the value, the states that matter (focused, checked, disabled, required, invalid with the page's message), a link's destination, and where it is when not in view. `[red]` is the colour of its outline on the `view` screenshot. An id stays valid for the element's whole life in the document, across scrolls and listings.

Each page gets its own letters: `a12` on one page, `b12` on the next (after a navigation, a reload, or in another tab), and so on; read the ids off the latest listing. A page that reloads itself (a cookie banner often does) is a new page; one restored by going back keeps its letters, and its ids work again. The `view` screenshot's badges always read `a12`; on a later page `view` says which letters they stand for.

Elements outside the view can be clicked directly: the click scrolls them in first. Elements marked covered cannot: close what covers them (a cookie banner, a dialog, a menu) first. `Open on top:` lines name dialogs, drawers and menus; with one open, only its contents are listed unless you observe with `scope: "all"`.

## Forms

- `fill_form` fills up to 30 fields in one call (`fields: [{ id, value, how? }]`, optional `exact`, optional `after`): text fields, textareas, contenteditable editors, native `<select>` dropdowns, checkboxes and radios (`"true"`/`"false"`), date/time inputs, colour pickers (`#rrggbb`) and range sliders. It reads every field back and stops immediately if filling a field adds new fields, removes or disables a later target, opens a blocking dialog or navigates; it does not submit the form. Prefer it over separate per-field calls on multi-field forms.
- `type` with an `id` clicks into the field first. `clear: true` replaces what it holds; `submit: true` presses Enter after.
- Rare typos are typed and corrected like a person's, never in passwords, numbers, one-time codes or card fields. Use `exact: true` when even a corrected typo would matter (a field that validates on every key).
- Native controls have their own tools, which work them as a person does and check the result: `select_option` (by visible text or value; a wrong one is refused with the options there are), `fill_date` (`2024-05-03`, `14:30`, `2024-05-03T14:30`, `2024-05`, `2024-W18`), `pick_color` (`#rrggbb`), `upload` (absolute or working-folder paths; the field, its label or the button that opens it), `drag` (onto an element, a point, or a slider's `value`). Use them rather than typing into such fields.
- `paste` is quicker than `type` for long text and is a real paste to the page.
- The listing shows each field's value afterwards; check it rather than assuming.
- A JavaScript `alert`, `confirm` or `prompt` blocks the page: the action that opened it says so, and you answer with `dialog`.

## Editors that draw their own text (Google Docs)

Google Docs draws each page on a canvas: the listing shows the body as `Canvas` lines, and an element click on them is refused. On a Chromaphore build newer than release 2.0.0 the listing ends with the text those canvases show ("Canvas text in view:", one line per line of text), and each action's answer ends with the lines that changed. Work from that text:

- `click` with `text_before` and/or `text_after` clicks at that place in the text: between two characters it puts the caret there; `count: 2` takes a word, `count: 3` a paragraph, `modifiers: ["Shift"]` extends the selection. `drag` with `select` (and `text_before`/`text_after` around it when needed) selects that text. The text must read so in exactly one place in view; whitespace counts as one space, and a space you put after the place aims at the end of the word before it. A refusal says how many places read so: give more text, or `scroll` the place into view (nothing scrolls by itself).
- On an older build, or where the canvas text does not help, aim by points: `click` with `x` and `y` (CSS pixels of the view), `drag` from `from_x`, `from_y` to `x`, `y`. Read positions off a fresh `view`; on a large view pass them with its `snapshot_id`, or divide by the scale `view` gives. A point read off the image is good to a few pixels, not to the boundary between two letters: reach an exact spot with keys from a known one (`Home`, `End`, `Ctrl+ArrowLeft`/`Ctrl+ArrowRight`). On an older build a drag between two points inside a frame of another site is refused (a click at a point there works).
- A press on text that is already selected drags that text in an editor instead of starting a new selection: the answer then says "native drag, dropped", and the text has moved. Collapse the selection first: an arrow key, or a click elsewhere.
- Keys go to the listed `textbox "Document content"`. Pass its id as `expect_focus` to `type`, `press` and `paste`: Docs opens boxes that take the focus (a Gemini prompt opens when text is selected), and then nothing is sent; the refusal names what has the focus. On a newer build `type` also stops when the focus leaves midway and says what went out; an older one checks once, before the first key.
- Use `after: "none"` on actions there: each key changes much of the listing, and the answer still says what opened on top, where the focus went, and the canvas/Docs caret lines. For a `view`, `observe` first.
- `type` with `keys` plays a burst as scripted: strings, `{"bs": 3}`, `{"pause_ms": 800}`, `{"press": "Ctrl+I"}` (italics on or off; a shortcut's key is a named key or one ASCII character, so type other characters as text). Give `keys` or `text`, not both. The answer says what the burst leaves (a plain `{"press": "Enter"}` counts as a newline), unless it presses keys whose effect on the text cannot be followed (arrows, Delete, Ctrl+A, Ctrl+V, Ctrl+Z). If a step fails midway, the answer says what went out before it.
- On a newer build, observe, navigate and every action there end with one or two `Docs` lines: where the caret is (`Docs caret: after "…" and before "…".`, with `(at the start of a line)` or `(at the end of a line)`, or an empty line), what is selected (`Docs selection: "…" (N characters as drawn, on M line(s)).`, lines joined with `\n`, saying when the space or break at a line's end is selected too and when the selection is grey because the document lacks the focus), or that neither shows. Check them before typing: they tell you where the keys will go.
- The text as drawn cannot tell a wrap from a paragraph break or count the spaces in a gap. For the exact selected text, copy it (`press` Ctrl+C) and read `clipboard`.
- `clipboard` reads the browser's own clipboard (after the page's copy, Ctrl+C) or sets it (`set`) for a Ctrl+V; newer builds only.
- On a newer build, when the focus leaves midway, `type` says how many characters had their key go down (they reached a field) and which of them may have gone to the field that took the focus.
- Docs changes what you type by its own substitutions (Tools > Preferences): `"` becomes `“` or `”`, `--` an en dash, `...` an ellipsis, `(c)` ©, `1/2` ½. `paste` puts in plain text, which takes the formatting at the caret.
- The document's exact text: `fetch` its export, `https://docs.google.com/document/d/<id>/export?format=txt`, or `format=docx` with `save_to` for the formatting (an HTML page with `save_to` is saved as the Markdown `fetch` renders it to, unless `mode: "raw"`). It is the saved state, so wait for "Saved to Drive" first.

## Reading state

`eval_js` evaluates an expression in the page and returns JSON: use it for application state, `localStorage`, computed values, or checking what the DOM holds. Do not use it to click or type: script events are not trusted input and miss what the page does on real input.

`fetch` reads a URL through the same browser (its cookies, fingerprint and network) without opening a tab: a page as Markdown, JSON or text as it is, or an API call with a method, headers and a body. Prefer it to navigating when you only need a page's content. It says when a bot challenge or a block got in the way.

`record_start` / `record_stop` capture everything the browser sends and receives, from inside it, to a folder with a HAR, a grep-able `requests.txt` and a `summary.md`. Use it to see which requests a page makes, what an API returned, or why something failed. The files hold cookies: keep them out of version control.

`video_start` / `video_pause` / `video_resume` / `video_mark` / `video_stop` record the selected tab to an MP4 (with the synthetic pointer and an `.events.ndjson` timeline sidecar marking actions, clicks, pauses and tab switches). Choose `fps` (1–60) and `idle` (`"cut"` records only during action calls and a second after; `"keep"` is real time); a recording also ends when its tab closes or `max_minutes` is reached. Recordings are not redacted: keep them out of version control when pages hold sensitive data.

`screenshot` saves a PNG for the user or for a bug report (the model sees nothing); `view` is for you. `fingerprint` says what this launch shows sites about the machine.

## Profiles and fingerprints

`browser_open` answers with the profile path and the fingerprint seed. Pass `profile` back to reuse cookies and logins (for testing a signed-in flow, sign in once, then reuse the profile); pass `seed` back to keep the same fingerprint, which sites expect from a returning visitor. A fresh profile with a random seed is a first-time visitor.

For a one-off check you will not come back to, pass `profile: "temp"`: a fresh profile deleted when the browser closes, so test runs do not pile up profile folders. Its downloads and the files `fetch` saves go with it: copy out what you need before `browser_close`.

A profile can be open in one browser at a time.
