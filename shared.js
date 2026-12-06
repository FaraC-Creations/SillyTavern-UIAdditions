/**
 * Shared helpers for UI Additions: settings, notifications, element builders, and the
 * floating panels (moving, resizing, keeping on screen and stacking come from the Extension
 * Framework, decisions D11–D13).
 */

import { EXT, fw } from './fw.js';

const MODULE = 'ui_additions';
export const SCALE_MIN = 50;
export const SCALE_MAX = 200;
const PANEL_KEYS = ['group', 'lore'];

const PANEL_DEFAULTS = Object.freeze({
    visible: true,
    collapsed: false,
});

const HOME_DEFAULTS = Object.freeze({
    enabled: true,
    maxChats: 100,
    sort: 'recent', // recent | lorebook | character
    pinsImported: false,
});

const SIDEBAR_DEFAULTS = Object.freeze({
    hideGroups: true,
    paging: false,
    popupEditor: true,
    savedPerPage: null, // the page size to restore when paging is turned back on
    // Persona list
    personaPaging: false,      // pages (SillyTavern's) instead of one scrolling list
    personaPopup: false,       // pop-up mode: one click selects, a second click opens the persona's pop-up
    savedPersonaPerPage: null, // the page size to restore when pages are turned back on
});

const ANSWER_DEFAULTS = Object.freeze({
    inputBar: true, // the Answer now button on the input bar (shown only while the AI is thinking)
});

const COVER_GEN_DEFAULTS = Object.freeze({
    framing: '',
    format: 'natural',
    art: 'none',
    filter: 'none',
    aspect: '2:3',
    steps: '',
    cfg: '',
    seed: '',
    useMessages: true,
    messageCount: 20,
});

export function ctx() {
    return SillyTavern.getContext();
}

let avatarIndex = null;
/**
 * A character by avatar file name, without searching the whole list each time: the lookup table
 * is built once and kept until the current task ends (SillyTavern changes its list between tasks).
 */
export function characterByAvatar(avatar) {
    if (!avatarIndex) {
        avatarIndex = new Map();
        for (const ch of ctx().characters ?? []) if (ch?.avatar) avatarIndex.set(ch.avatar, ch);
        queueMicrotask(() => { avatarIndex = null; });
    }
    return avatar ? avatarIndex.get(avatar) ?? null : null;
}

const obj = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** The extension's settings object, created and filled with defaults as needed. */
export function rootSettings() {
    const store = ctx().extensionSettings;
    if (!obj(store[MODULE])) store[MODULE] = {};
    const root = store[MODULE];

    for (const key of PANEL_KEYS) {
        if (!obj(root[key])) root[key] = {};
        for (const [name, value] of Object.entries(PANEL_DEFAULTS)) {
            if (root[key][name] === undefined) root[key][name] = value;
        }
    }
    if (!obj(root.loreTrees)) root.loreTrees = {};
    if (!obj(root.home)) root.home = {};
    for (const [name, value] of Object.entries(HOME_DEFAULTS)) {
        if (root.home[name] === undefined) root.home[name] = value;
    }
    if (!obj(root.covers)) root.covers = {};
    if (!obj(root.covers.chats)) root.covers.chats = {};
    if (!obj(root.covers.books)) root.covers.books = {};
    for (const key of ['pins', 'hidden', 'renames', 'coverGen', 'wand', 'sidebar', 'answerNow']) {
        if (!obj(root[key])) root[key] = {};
    }
    if (root.wand.enabled === undefined) root.wand.enabled = true;
    if (root.wand.tab !== 'core' && root.wand.tab !== 'ext') root.wand.tab = 'core';
    for (const [name, value] of Object.entries(SIDEBAR_DEFAULTS)) {
        if (root.sidebar[name] === undefined) root.sidebar[name] = value;
    }
    for (const [name, value] of Object.entries(ANSWER_DEFAULTS)) {
        if (root.answerNow[name] === undefined) root.answerNow[name] = value;
    }
    for (const [name, value] of Object.entries(COVER_GEN_DEFAULTS)) {
        if (root.coverGen[name] === undefined) root.coverGen[name] = value;
    }
    return root;
}

export function panelSettings(key) {
    return rootSettings()[key];
}

export function saveSettings() {
    ctx().saveSettingsDebounced();
}

/* ------------------------------------------------------------ the framework -- */

export const h = (...a) => fw().dom.h(...a);
export const icon = (name) => fw().dom.icon(name);

/** Notifications titled "UI Additions", with the framework's durations (D29). */
export const toast = Object.fromEntries(['info', 'success', 'warning', 'error'].map((type) => [type, (message) => fw().toast.toast(EXT, type, message)]));

/** A root element for a pop-up window (themed, sized by UI Additions' interface size). */
export const makeRoot = (extraClass = '') => fw().dialogs.makeRoot(EXT, extraClass);

/** Shows a SillyTavern popup as a framework window: top bar, ×, movable, resizable. */
export const showPopup = (popup, kind) => fw().dialogs.showPopup(popup, { ext: EXT, kind });

/* --------------------------------------------------------------- sizes ---- */

/** A panel's size (or the story cards' size), in percent. Kept per device (decision D10). */
export function getScale(key) {
    const value = fw().settings.deviceValue(`${EXT}:${key}Scale`, 100);
    return Math.min(SCALE_MAX, Math.max(SCALE_MIN, Math.round(Number(value) || 100)));
}

export function setScale(key, value) {
    fw().settings.setDeviceValue(`${EXT}:${key}Scale`, Math.min(SCALE_MAX, Math.max(SCALE_MIN, Math.round(Number(value) || 100))));
}

/* ------------------------------------------------------------ floating panels -- */

const controls = new Map();

/**
 * Makes a panel movable by its header and resizable from a small corner grip that shows only
 * while it's expanded (decision D12). No visible grab bar; with the header focused, arrow keys
 * move it, and a double-click on the header or Home puts it back.
 * @param {HTMLElement} panel
 * @param {string} key 'group' or 'lore'
 * @param {() => void} [onStart] Runs when a move begins (e.g. to close menus).
 */
export function makeMovable(panel, key, onStart = () => { }) {
    const header = panel.querySelector('.gto-header');
    header.addEventListener('pointerdown', (event) => { if (!event.target.closest('button')) onStart(); });
    controls.set(key, fw().windows.makeWindowControls(panel, {
        ext: EXT,
        kind: key,
        dragArea: header,
        panel: true,
        resize: 'small',
        resizeWhen: () => !panelSettings(key).collapsed,
        min: { w: 200, h: 90 },
    }));
}

/** Puts a panel where it was left, or at defaultPosition(panel) the first time, on screen. */
export function applyPosition(panel, key, defaultPosition) {
    if (!panel) return;
    const c = controls.get(key);
    if (c?.hasPlace()) {
        c.refresh();
        return;
    }
    const { left, top } = defaultPosition(panel);
    const width = panel.offsetWidth || 280;
    panel.style.left = `${Math.min(Math.max(0, left), Math.max(0, window.innerWidth - width))}px`;
    panel.style.top = `${Math.min(Math.max(0, top), Math.max(0, window.innerHeight - 36))}px`;
    c?.refresh();
}

/** Keeps a panel on screen after its size changed (e.g. collapsing). */
export function clampPanel(panel) {
    if (!panel || panel.style.display === 'none') return;
    controls.get(panel.dataset.uiaKey)?.refresh();
}

/** Back to the default place and size. */
export function resetPanel(key) {
    controls.get(key)?.reset();
}

/** Standard header/collapse/scale handling done on every render. */
export function applyChrome($panel, key) {
    const s = panelSettings(key);
    $panel[0].dataset.uiaKey = key;
    $panel[0].style.setProperty('--gto-scale', String(getScale(key) / 100));
    $panel.toggleClass('gto-collapsed', Boolean(s.collapsed));
    $panel.find('.gto-collapse')
        .toggleClass('fa-chevron-up', !s.collapsed)
        .toggleClass('fa-chevron-down', Boolean(s.collapsed))
        .attr('title', s.collapsed ? 'Expand' : 'Collapse');
    controls.get(key)?.refresh();
}

/**
 * Panel drop-down menus float over the page (fixed, in <body>), so a panel's edges never clip
 * them. The menu opens under its anchor (or above it when there's no room), a little smaller
 * than the panel's text, and stays on screen.
 * @param {HTMLElement} menu
 * @param {HTMLElement} anchor
 * @param {HTMLElement} panel
 */
export function placeFloatingMenu(menu, anchor, panel) {
    if (menu.parentElement !== document.body) document.body.append(menu);
    menu.classList.add('uia-floating-menu');
    menu.style.fontSize = `${parseFloat(getComputedStyle(panel).fontSize) * 0.85}px`;
    menu.hidden = false;
    const a = anchor.getBoundingClientRect();
    const m = menu.getBoundingClientRect();
    const gap = 4;
    const left = Math.max(gap, Math.min(a.left, window.innerWidth - m.width - gap));
    let top = a.bottom + gap;
    if (top + m.height > window.innerHeight - gap && a.top - m.height - gap > 0) top = a.top - m.height - gap;
    top = Math.max(gap, Math.min(top, window.innerHeight - m.height - gap));
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
}
