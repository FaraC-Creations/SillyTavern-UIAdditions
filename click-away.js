/**
 * Click Away to Save Edits (from the click-away-save extension), built for SillyTavern 1.19.
 *
 * Feature 1 — Click away to save:
 *   While a message (or reasoning block) is being edited, clicking anywhere that isn't
 *   part of the editor itself saves the edit and closes the editor, exactly as if ✓ had
 *   been pressed. "Part of the editor" means the edit box, the edit toolbar and the
 *   reasoning block of that message. Blank space beside the edit box, the avatar, the
 *   name line, swipe arrows, images etc. all count as clicking away. The click then
 *   carries on and does whatever it would normally do.
 *
 * Feature 2 — Cursor where you click:
 *   With SillyTavern's own "Click to Edit" option on, clicking a message's text opens the
 *   editor with the cursor at the spot you clicked (instead of at the end), and scrolls
 *   the chat so the clicked line stays under the pointer. Works for reasoning blocks too.
 *
 * Feature 3 — Keep your place:
 *   The edit box shows raw text, and the saved message is rendered (usually shorter), so
 *   closing an editor shifts everything around it. Just before an editor closes (clicking
 *   away, ✓, Enter, ✕), note the line of text in the middle of the visible part of the edit
 *   box (or, if it's off screen, the first message in view). After the message is re-drawn,
 *   scroll so that text is back at the same height on screen.
 *
 * Nothing in SillyTavern is modified; the extension presses the existing ✓ buttons and
 * adjusts the cursor in the editor SillyTavern opens.
 */

import { ctx, rootSettings } from './shared.js';

const LOG_PREFIX = '[UI Additions: Click Away to Save]';

const CLICK_AWAY_DEFAULTS = Object.freeze({
    enabled: true,          // Feature 1
    cursorAtClick: true,    // Feature 2
    keepPlace: true,        // Feature 3
});

/** Clicks on these never count as "clicking away" (overlays the user may need mid-edit). */
const IGNORED_TARGETS = [
    'dialog',
    '.popup',
    '#shadow_popup',
    '#dialogue_popup',
    '#toast-container',
    '.autoComplete-wrap',
    '.autoComplete-detailsWrap',
    '.select2-container',
    '.select2-results',
].join(', ');

/** Parts of a message being edited that count as "inside the editor". */
const EDITOR_PARTS = [
    '#curEditTextarea',
    '.reasoning_edit_textarea',
    '.mes_edit_buttons',
    '.mes_reasoning_details',
].join(', ');

/** Longest we wait for SillyTavern to finish saving before replaying the click anyway. */
const SAVE_TIMEOUT_MS = 2000;
/** Longest we wait for an editor to appear after a Click-to-Edit click. */
const EDITOR_OPEN_TIMEOUT_MS = 4000;
/** How much surrounding text is used to find the clicked spot in the raw message. */
const CONTEXT_LENGTHS = [40, 24, 12, 6];

let eventSource = null;
let event_types = null;

let lastPointerDownTarget = null;
let lastPointerDownOnScrollbar = false;
let queue = Promise.resolve();
/** Incremented for every new cursor-placement request; older requests give up. */
let placementToken = 0;

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export function clickAwaySettings() {
    const root = rootSettings();
    if (!root.clickAway || typeof root.clickAway !== 'object') root.clickAway = {};
    for (const [key, value] of Object.entries(CLICK_AWAY_DEFAULTS)) {
        if (!Object.hasOwn(root.clickAway, key)) root.clickAway[key] = value;
    }
    return root.clickAway;
}

const getSettings = clickAwaySettings;

/** SillyTavern's own "Click to Edit" option, or null if it can't be read. */
function isStClickToEditOn() {
    const value = SillyTavern.getContext().powerUserSettings?.click_to_edit;
    return typeof value === 'boolean' ? value : null;
}

// ---------------------------------------------------------------------------
// Feature 1: click away to save
// ---------------------------------------------------------------------------

/** @returns {HTMLElement[]} Message elements with an open message or reasoning editor. */
function getMessagesBeingEdited() {
    const result = new Set();
    const mainEditor = document.getElementById('curEditTextarea');
    const mainMes = mainEditor?.closest('.mes');
    if (mainMes) result.add(mainMes);
    for (const textarea of document.querySelectorAll('#chat .reasoning_edit_textarea')) {
        const mes = textarea.closest('.mes');
        if (mes) result.add(mes);
    }
    return /** @type {HTMLElement[]} */ ([...result]);
}

/**
 * Is the node part of the editor UI of this message?
 * @param {HTMLElement} mes
 * @param {Node} node
 */
function isInsideEditor(mes, node) {
    if (!(node instanceof Node) || !mes.contains(node)) return false;
    const el = node instanceof Element ? node : node.parentElement;
    const part = el?.closest(EDITOR_PARTS);
    return !!part && mes.contains(part);
}

/** @param {PointerEvent} event */
function isOnScrollbar(event) {
    const el = event.target;
    if (!(el instanceof HTMLElement)) return false;
    const hasVScroll = el.scrollHeight > el.clientHeight;
    const hasHScroll = el.scrollWidth > el.clientWidth;
    if (!hasVScroll && !hasHScroll) return false;
    return (hasVScroll && event.offsetX >= el.clientWidth) || (hasHScroll && event.offsetY >= el.clientHeight);
}

/**
 * Resolves once eventSource emits `type` for the given message id (or after a timeout),
 * deferred by a macrotask so SillyTavern's own post-emit cleanup has run.
 */
function waitForMessageEvent(type, messageId) {
    return new Promise((resolve) => {
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            const off = eventSource.removeListener ?? eventSource.off;
            try { off?.call(eventSource, type, handler); } catch { /* ignore */ }
            setTimeout(resolve, 0);
        };
        const handler = (id) => {
            if (Number(id) === messageId) finish();
        };
        const timer = setTimeout(() => {
            console.warn(`${LOG_PREFIX} Timed out waiting for ${type} on message #${messageId}.`);
            finish();
        }, SAVE_TIMEOUT_MS);
        eventSource.on(type, handler);
    });
}

/** Presses ✓ for whatever editor is open in this message and waits for it to close. */
async function saveAndClose(mes) {
    const messageId = Number(mes.getAttribute('mesid'));

    if (mes.querySelector('#curEditTextarea')) {
        const doneButton = mes.querySelector('.mes_edit_done');
        if (doneButton) {
            const closed = waitForMessageEvent(event_types.MESSAGE_UPDATED, messageId);
            $(doneButton).trigger('click');
            await closed;
            return;
        }
    }

    if (mes.querySelector('.reasoning_edit_textarea')) {
        const reasoningDone = mes.querySelector('.mes_reasoning_edit_done');
        if (reasoningDone) {
            $(reasoningDone).trigger('click');
            await new Promise(resolve => setTimeout(resolve, 0));
        }
    }
}

function replayClick(target) {
    if (!target.isConnected) return;
    if (target instanceof HTMLElement) {
        target.click();
    } else {
        target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    }
}

// ---------------------------------------------------------------------------
// Feature 2: cursor where you click
// ---------------------------------------------------------------------------

const WORD_CHAR = /[\p{L}\p{N}]/u;
const MARKUP_CHARS = new Set(['*', '_', '~', '`']);

/**
 * Text before/after a point inside a container, as rendered.
 * @param {HTMLElement} container
 * @param {number} x
 * @param {number} y
 * @returns {{before: string, after: string} | null}
 */
function getRenderedTextAround(container, x, y) {
    let node = null;
    let offset = 0;
    if (typeof document.caretPositionFromPoint === 'function') {
        const pos = document.caretPositionFromPoint(x, y);
        if (pos) { node = pos.offsetNode; offset = pos.offset; }
    } else if (typeof document.caretRangeFromPoint === 'function') {
        const range = document.caretRangeFromPoint(x, y);
        if (range) { node = range.startContainer; offset = range.startOffset; }
    }
    if (!node || !container.contains(node)) return null;

    try {
        const beforeRange = document.createRange();
        beforeRange.selectNodeContents(container);
        beforeRange.setEnd(node, offset);
        const afterRange = document.createRange();
        afterRange.selectNodeContents(container);
        afterRange.setStart(node, offset);
        return { before: beforeRange.toString(), after: afterRange.toString() };
    } catch {
        return null;
    }
}

/**
 * Keeps only letters and digits, with a map back to positions in the original string.
 * @param {string} text
 */
function toWordChars(text) {
    let chars = '';
    const map = [];
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (WORD_CHAR.test(c)) {
            chars += c.toLowerCase();
            map.push(i);
        }
    }
    return { chars, map };
}

/** All start indices of needle in haystack. */
function findAll(haystack, needle) {
    const hits = [];
    if (!needle) return hits;
    let i = haystack.indexOf(needle);
    while (i !== -1) {
        hits.push(i);
        i = haystack.indexOf(needle, i + 1);
    }
    return hits;
}

/**
 * Finds where, in the raw text, the rendered click position falls.
 * @param {string} raw Raw message text (as in the edit box)
 * @param {string} renderedBefore Rendered text before the click
 * @param {string} renderedAfter Rendered text after the click
 * @returns {{ index: number, exact: boolean }}
 */
function mapRenderedToRaw(raw, renderedBefore, renderedAfter) {
    const rawW = toWordChars(raw);
    const before = toWordChars(renderedBefore).chars;
    const after = toWordChars(renderedAfter).chars;
    const total = before.length + after.length;
    const ratio = total > 0 ? before.length / total : 1;
    const expected = ratio * rawW.chars.length;

    /** Picks the hit closest to where we'd expect it proportionally. */
    const nearest = (positions) => positions.reduce((best, p) => (Math.abs(p - expected) < Math.abs(best - expected) ? p : best));

    let k = null;
    for (const len of CONTEXT_LENGTHS) {
        const b = before.slice(-len);
        const a = after.slice(0, len);
        if (b.length + a.length < 4) continue;
        const both = findAll(rawW.chars, b + a).map(p => p + b.length);
        if (both.length) { k = nearest(both); break; }
    }
    if (k === null) {
        for (const len of CONTEXT_LENGTHS) {
            const b = before.slice(-len);
            const a = after.slice(0, len);
            const hits = [
                ...(b.length >= 4 ? findAll(rawW.chars, b).map(p => p + b.length) : []),
                ...(a.length >= 4 ? findAll(rawW.chars, a) : []),
            ];
            if (hits.length) { k = nearest(hits); break; }
        }
    }

    if (k === null) {
        // Fallback: same proportion of the way through the raw text, snapped to a word start.
        let index = Math.round(ratio * raw.length);
        while (index > 0 && index < raw.length && !/\s/.test(raw[index - 1])) index--;
        return { index, exact: false };
    }

    // Convert the word-char position into a raw index, keeping the caret on the correct
    // side of whitespace/punctuation that sits next to it.
    if (rawW.map.length === 0) return { index: raw.length, exact: true };
    const lastBefore = renderedBefore.slice(-1);
    if (k <= 0) return { index: rawW.map[0], exact: true };
    if (lastBefore && /\s/.test(lastBefore) && k < rawW.map.length) {
        return { index: rawW.map[k], exact: true };
    }
    let index = rawW.map[k - 1] + 1;
    // Step over punctuation that the user clicked after (e.g. "end.|"), skipping markup chars.
    const trailing = (renderedBefore.match(/[^\p{L}\p{N}\s]*$/u) || [''])[0];
    for (const ch of trailing) {
        while (index < raw.length && MARKUP_CHARS.has(raw[index]) && raw[index] !== ch) index++;
        if (raw[index] === ch) index++;
        else break;
    }
    return { index: Math.min(index, raw.length), exact: true };
}

/**
 * Vertical position of a caret index inside a textarea, relative to the textarea's top border edge.
 * Uses an off-screen mirror element with the same text layout.
 * @param {HTMLTextAreaElement} textarea
 * @param {number} index
 */
function getCaretOffsetTop(textarea, index) {
    const style = getComputedStyle(textarea);
    const mirror = document.createElement('div');
    const props = [
        'boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
        'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderStyle',
        'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariant', 'fontStretch',
        'letterSpacing', 'wordSpacing', 'lineHeight', 'textTransform', 'textIndent', 'tabSize',
        'overflowWrap', 'wordBreak',
    ];
    for (const p of props) mirror.style[p] = style[p];
    mirror.style.position = 'absolute';
    mirror.style.visibility = 'hidden';
    mirror.style.top = '0';
    mirror.style.left = '-9999px';
    mirror.style.whiteSpace = 'pre-wrap';
    mirror.style.height = 'auto';
    mirror.style.overflow = 'hidden';
    mirror.textContent = textarea.value.slice(0, index);
    const marker = document.createElement('span');
    marker.textContent = '​';
    mirror.appendChild(marker);
    document.body.appendChild(mirror);
    const top = marker.offsetTop;
    const height = marker.offsetHeight;
    mirror.remove();
    return { top, height };
}

/**
 * Puts the caret at `index` and scrolls so that line sits at screen position `clientY`.
 * @param {HTMLTextAreaElement} textarea
 * @param {number} index
 * @param {number} clientY
 */
function placeCaret(textarea, index, clientY) {
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(index, index);

    const { top, height } = getCaretOffsetTop(textarea, index);

    // If the edit box scrolls internally, bring the caret into its view first.
    if (textarea.scrollHeight > textarea.clientHeight + 1) {
        const wanted = top - textarea.clientHeight / 2;
        textarea.scrollTop = Math.max(0, wanted);
    }

    const chatEl = document.getElementById('chat');
    if (!chatEl) return;
    const caretClientY = textarea.getBoundingClientRect().top + top - textarea.scrollTop + height / 2;
    const delta = caretClientY - clientY;
    if (Math.abs(delta) > 1) {
        chatEl.scrollTop += delta;
    }
}

/**
 * Remembers a Click-to-Edit click and, once SillyTavern opens the editor, moves the caret there.
 * @param {MouseEvent} event
 * @param {Element} target
 */
function prepareCursorPlacement(event, target) {
    const token = ++placementToken;
    if (!getSettings().cursorAtClick) return;
    if (isStClickToEditOn() === false) return;
    if (window.getSelection()?.toString()) return; // SillyTavern won't open the editor in this case

    const region = target.closest('.mes_text, .mes_reasoning');
    const mes = region?.closest('#chat .mes');
    if (!region || !mes) return;
    const kind = region.classList.contains('mes_reasoning') ? 'reasoning' : 'message';
    // Already editing this part? (The reasoning editor sits beside .mes_reasoning, not inside it.)
    if (kind === 'reasoning' ? mes.querySelector('.reasoning_edit_textarea') : mes.querySelector('#curEditTextarea')) return;
    const rendered = getRenderedTextAround(/** @type {HTMLElement} */ (region), event.clientX, event.clientY);
    const rect = region.getBoundingClientRect();
    const fallbackRatio = rect.height > 0 ? Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)) : 1;
    const clientY = event.clientY;
    const startedAt = performance.now();

    const findEditor = () => {
        if (!mes.isConnected) return null;
        return /** @type {HTMLTextAreaElement|null} */ (kind === 'reasoning'
            ? mes.querySelector('.reasoning_edit_textarea')
            : mes.querySelector('#curEditTextarea'));
    };

    let settledFrames = 0;
    const tick = () => {
        if (token !== placementToken) return;
        if (performance.now() - startedAt > EDITOR_OPEN_TIMEOUT_MS) return;
        const textarea = findEditor();
        if (!textarea) {
            requestAnimationFrame(tick);
            return;
        }
        // Let SillyTavern finish its own focus/scroll handling and auto-sizing first.
        if (settledFrames++ < 2) {
            requestAnimationFrame(tick);
            return;
        }
        const raw = textarea.value;
        let index;
        if (rendered) {
            index = mapRenderedToRaw(raw, rendered.before, rendered.after).index;
        } else {
            index = Math.round(fallbackRatio * raw.length);
            while (index > 0 && index < raw.length && !/\s/.test(raw[index - 1])) index--;
        }
        try {
            placeCaret(textarea, index, clientY);
        } catch (error) {
            console.warn(`${LOG_PREFIX} Could not place cursor`, error);
        }
    };
    requestAnimationFrame(tick);
}

// ---------------------------------------------------------------------------
// Event handlers
// ---------------------------------------------------------------------------

function onPointerDown(event) {
    if (event.button !== 0) return;
    lastPointerDownTarget = event.target;
    lastPointerDownOnScrollbar = isOnScrollbar(event);
    noteAnchor();
}

/** @param {MouseEvent} event */
function onClickCapture(event) {
    if (!event.isTrusted || event.button !== 0) return;

    const target = /** @type {Element} */ (event.target);
    if (!(target instanceof Element) || !target.isConnected) return;

    // Feature 2: note where a Click-to-Edit click landed (before anything re-renders).
    try {
        prepareCursorPlacement(event, target);
    } catch (error) {
        console.warn(`${LOG_PREFIX} Cursor placement failed`, error);
    }

    // Feature 1: save open editors when clicking away from them.
    if (!getSettings().enabled) return;
    if (target.closest(IGNORED_TARGETS)) return;
    if (lastPointerDownOnScrollbar) return;

    const editing = getMessagesBeingEdited();
    if (!editing.length) return;

    const downTarget = lastPointerDownTarget instanceof Node ? lastPointerDownTarget : target;
    const toClose = editing.filter(mes => !isInsideEditor(mes, target) && !isInsideEditor(mes, downTarget));
    if (!toClose.length) return;

    event.preventDefault();
    event.stopImmediatePropagation();

    queue = queue
        .then(async () => {
            for (const mes of toClose) {
                if (!mes.isConnected) continue;
                try {
                    await saveAndClose(mes);
                } catch (error) {
                    console.error(`${LOG_PREFIX} Failed to save message edit`, error);
                }
            }
            // A click on the text area of a message we just closed only closes it.
            // Replaying it would make SillyTavern's Click to Edit reopen the editor at once.
            const onClosedText = toClose.some(mes => mes.contains(target) && target.closest('.mes_text, .mes_reasoning'));
            if (onClosedText) {
                placementToken++;
                return;
            }
            replayClick(target);
        })
        .catch(error => console.error(LOG_PREFIX, error));
}

// ---------------------------------------------------------------------------
// Feature 3: keep your place when an editor closes
// ---------------------------------------------------------------------------

/** How long a noted anchor stays usable (the editor must close soon after). */
const ANCHOR_TTL_MS = 2500;
/** Last noted anchor: { at, ...text or element anchor } */
let anchor = null;
let editorWasOpen = false;

function chatElement() {
    return document.getElementById('chat');
}

function openEditors() {
    return /** @type {HTMLTextAreaElement[]} */ ([...document.querySelectorAll('#chat #curEditTextarea, #chat .reasoning_edit_textarea')]);
}

/** Raw-text index of the line at `y` (relative to the textarea's top border edge, including scroll). */
function indexAtY(textarea, y) {
    const text = textarea.value;
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        const { top } = getCaretOffsetTop(textarea, mid);
        if (top <= y) lo = mid;
        else hi = mid - 1;
    }
    // Start of that line's first word.
    while (lo > 0 && !/\s/.test(text[lo - 1])) lo--;
    return lo;
}

/** Note what's on screen now, so it can be put back after the editor closes. */
function computeAnchor() {
    const chat = chatElement();
    if (!chat) return null;
    const view = chat.getBoundingClientRect();
    const editors = openEditors();

    for (const textarea of editors) {
        const rect = textarea.getBoundingClientRect();
        const top = Math.max(rect.top, view.top);
        const bottom = Math.min(rect.bottom, view.bottom);
        if (bottom - top < 4) continue; // not on screen
        const mes = textarea.closest('.mes');
        if (!mes) continue;
        const y = (top + bottom) / 2;
        const index = indexAtY(textarea, y - rect.top + textarea.scrollTop);
        const caret = getCaretOffsetTop(textarea, index);
        return {
            type: 'text',
            mesId: mes.getAttribute('mesid'),
            kind: textarea.classList.contains('reasoning_edit_textarea') ? 'reasoning' : 'message',
            before: textarea.value.slice(Math.max(0, index - 200), index),
            after: textarea.value.slice(index, index + 200),
            ratio: textarea.value.length ? index / textarea.value.length : 0,
            screenY: rect.top + caret.top - textarea.scrollTop,
        };
    }

    // The edit box is off screen: keep the first message in view where it is.
    for (const mes of chat.querySelectorAll(':scope > .mes')) {
        const rect = mes.getBoundingClientRect();
        if (rect.bottom > view.top + 1) {
            if (editors.some((t) => mes.contains(t))) return null; // the edited message itself; nothing stable to hold
            return { type: 'element', mesId: mes.getAttribute('mesid'), screenY: rect.top };
        }
    }
    return null;
}

function noteAnchor() {
    if (!getSettings().keepPlace || !openEditors().length) return;
    try {
        const found = computeAnchor();
        anchor = found ? { ...found, at: performance.now() } : null;
    } catch (error) {
        console.warn(`${LOG_PREFIX} Could not note the scroll position`, error);
        anchor = null;
    }
}

/** Where (screen y) the rendered message shows the text that was at the anchor. */
function renderedY(region, saved) {
    const walker = document.createTreeWalker(region, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let full = '';
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        nodes.push({ node, start: full.length });
        full += node.nodeValue;
    }
    const rendered = toWordChars(full);
    const before = toWordChars(saved.before).chars;
    const after = toWordChars(saved.after).chars;
    const expected = saved.ratio * rendered.chars.length;
    const nearest = (hits) => hits.reduce((best, p) => (Math.abs(p - expected) < Math.abs(best - expected) ? p : best));

    let k = null;
    for (const len of CONTEXT_LENGTHS) {
        const b = before.slice(-len);
        const a = after.slice(0, len);
        if (b.length + a.length < 4) continue;
        const both = findAll(rendered.chars, b + a).map((p) => p + b.length);
        if (both.length) { k = nearest(both); break; }
        const one = a.length >= 4 ? findAll(rendered.chars, a) : [];
        if (one.length) { k = nearest(one); break; }
    }

    const rect = region.getBoundingClientRect();
    if (k === null || !rendered.map.length) {
        return rect.top + saved.ratio * rect.height;
    }
    const charIndex = rendered.map[Math.min(k, rendered.map.length - 1)];
    const entry = nodes.findLast?.((n) => n.start <= charIndex) ?? [...nodes].reverse().find((n) => n.start <= charIndex);
    if (!entry) return rect.top + saved.ratio * rect.height;
    const range = document.createRange();
    const offset = Math.min(charIndex - entry.start, entry.node.nodeValue.length);
    range.setStart(entry.node, offset);
    range.setEnd(entry.node, Math.min(offset + 1, entry.node.nodeValue.length));
    const box = range.getClientRects()[0] ?? range.getBoundingClientRect();
    return box && (box.top || box.bottom) ? box.top : rect.top + saved.ratio * rect.height;
}

function restoreAnchor(saved) {
    const chat = chatElement();
    if (!chat || !saved) return;
    const mes = chat.querySelector(`:scope > .mes[mesid="${CSS.escape(String(saved.mesId))}"]`);
    if (!mes) return;
    let nowY;
    if (saved.type === 'element') {
        nowY = mes.getBoundingClientRect().top;
    } else {
        const region = saved.kind === 'reasoning' ? mes.querySelector('.mes_reasoning') : mes.querySelector('.mes_text');
        if (!region) return;
        nowY = renderedY(region, saved);
    }
    const delta = nowY - saved.screenY;
    if (Math.abs(delta) > 2) chat.scrollTop += delta;
}

/** Watch for editors closing; put the noted text back where it was. */
function watchEditors() {
    const chat = chatElement();
    if (!chat) return;
    editorWasOpen = openEditors().length > 0;
    new MutationObserver(() => {
        const open = openEditors().length > 0;
        if (editorWasOpen && !open) {
            const saved = anchor;
            anchor = null;
            if (saved && getSettings().keepPlace && performance.now() - saved.at < ANCHOR_TTL_MS) {
                // Let SillyTavern finish re-drawing the message first.
                requestAnimationFrame(() => requestAnimationFrame(() => {
                    try { restoreAnchor(saved); } catch (error) { console.warn(`${LOG_PREFIX} Could not restore the scroll position`, error); }
                }));
            }
        }
        editorWasOpen = open;
    }).observe(chat, { childList: true, subtree: true });
}

function onKeyDownCapture(event) {
    // Enter / Ctrl+Enter / Escape may close the editor: note the place first.
    if (event.key === 'Enter' || event.key === 'Escape') noteAnchor();
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

export function isStClickToEditOff() {
    return isStClickToEditOn() === false;
}

export function initClickAway() {
    clickAwaySettings();
    ({ eventSource, eventTypes: event_types } = ctx());
    document.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
    document.addEventListener('click', onClickCapture, { capture: true });
    document.addEventListener('keydown', onKeyDownCapture, { capture: true });
    watchEditors();
}
