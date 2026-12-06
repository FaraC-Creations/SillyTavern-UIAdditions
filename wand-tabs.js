/**
 * Wand menu tabs — splits SillyTavern's wand (extensions) menu into two tabs:
 *  - Core: SillyTavern's built-in items. They live in the fixed slots of the
 *    menu template (data bank, attach file, image generation, …).
 *  - Extensions: everything else, i.e. what user-installed extensions add
 *    directly to the menu.
 *
 * Nothing is moved: items stay where their extension put them, and the other
 * tab's items are only hidden. The tab bar sits at the bottom of the menu and
 * only appears when both tabs have something in them.
 */

import { ctx, rootSettings, saveSettings } from './shared.js';

/** The built-in slots of SillyTavern 1.19's wand menu template (templates/wandMenu.html). */
const CORE_SLOTS = new Set([
    'data_bank_wand_container',
    'attach_file_wand_container',
    'sd_wand_container',
    'caption_wand_container',
    'gallery_wand_container',
    'tts_wand_container',
    'screen_share_wand_container',
    'prompt_inspector_wand_container',
    'emulatorjs_wand_container',
    'notebook_wand_container',
    'chess_wand_container',
    'token_counter_wand_container',
    'dice_wand_container',
    'objective_wand_container',
    'translate_wand_container',
]);

const BAR_ID = 'uia_wand_tabs';
const TABS = [
    { value: 'core', label: 'Core', title: 'SillyTavern\'s own tools' },
    { value: 'ext', label: 'Extensions', title: 'Items added by extensions you installed' },
];

let menu = null;
let bar = null;
let observer = null;
let pending = false;

function settings() {
    return rootSettings().wand;
}

/** Shown by its extension (not hidden by it). Ignores our own tab hiding. */
function shownByOwner(el) {
    return !el.hidden && el.style.display !== 'none' && !el.classList.contains('displayNone');
}

function groupOf(el) {
    return CORE_SLOTS.has(el.id) ? 'core' : 'ext';
}

/** How many items each tab would show. A core slot counts each item inside it. */
function counts() {
    const result = { core: 0, ext: 0 };
    for (const el of menu.children) {
        if (el === bar || !shownByOwner(el)) continue;
        if (groupOf(el) === 'core') {
            result.core += [...el.children].filter(shownByOwner).length;
        } else {
            result.ext += 1;
        }
    }
    return result;
}

function ensureBar() {
    if (bar?.isConnected && bar.parentElement === menu) return bar;
    bar = document.createElement('div');
    bar.id = BAR_ID;
    bar.className = 'uia-wand-tabs';
    bar.setAttribute('role', 'tablist');
    bar.setAttribute('aria-label', 'Wand menu');
    for (const tab of TABS) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'uia-wand-tab';
        button.dataset.tab = tab.value;
        button.title = tab.title;
        button.setAttribute('role', 'tab');
        const label = document.createElement('span');
        label.textContent = tab.label;
        const count = document.createElement('span');
        count.className = 'uia-wand-count';
        button.append(label, count);
        // Keep the click from reaching SillyTavern's "click outside closes the menu" handler.
        button.addEventListener('click', (event) => {
            event.stopPropagation();
            select(tab.value);
        });
        bar.append(button);
    }
    bar.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        event.stopPropagation();
        const next = settings().tab === 'core' ? 'ext' : 'core';
        select(next);
        bar.querySelector(`[data-tab="${next}"]`)?.focus();
    });
    menu.append(bar);
    return bar;
}

/** Ask Popper (which places the open menu above the wand button) to re-measure. */
function reposition() {
    window.dispatchEvent(new Event('scroll'));
}

function select(tab) {
    if (settings().tab !== tab) {
        settings().tab = tab;
        saveSettings();
    }
    apply();
    reposition();
}

function clearTabs() {
    menu?.classList.remove('uia-wand-split', 'uia-wand-core', 'uia-wand-ext');
    for (const el of menu?.children ?? []) delete el.dataset.uiaWand;
    if (bar) bar.hidden = true;
}

/** Sort the menu's items into tabs and show the chosen one. */
function apply() {
    if (!menu) return;
    if (!settings().enabled) {
        clearTabs();
        bar?.remove();
        bar = null;
        return;
    }
    ensureBar();
    // Keep the tab bar last, below items added after it.
    if (menu.lastElementChild !== bar) menu.append(bar);

    for (const el of menu.children) {
        if (el === bar) continue;
        el.dataset.uiaWand = groupOf(el);
    }

    const n = counts();
    const split = n.core > 0 && n.ext > 0;
    const tab = settings().tab === 'ext' ? 'ext' : 'core';
    menu.classList.toggle('uia-wand-split', split);
    menu.classList.toggle('uia-wand-core', split && tab === 'core');
    menu.classList.toggle('uia-wand-ext', split && tab === 'ext');
    bar.hidden = !split;
    for (const button of bar.querySelectorAll('.uia-wand-tab')) {
        const active = button.dataset.tab === tab;
        button.classList.toggle('uia-on', active);
        button.setAttribute('aria-selected', String(active));
        button.tabIndex = active ? 0 : -1;
        button.querySelector('.uia-wand-count').textContent = String(n[button.dataset.tab]);
    }
}

function queueApply() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
        pending = false;
        apply();
    });
}

function attach(found) {
    menu = found;
    observer?.disconnect();
    observer = new MutationObserver((records) => {
        // Ignore our own changes (the bar's counts, the menu's tab classes, item markers).
        const relevant = records.some((r) => {
            if (bar && (r.target === bar || bar.contains(r.target))) return false;
            if (r.type === 'attributes' && (r.target === menu || r.attributeName === 'data-uia-wand')) return false;
            if (r.type === 'childList' && [...r.addedNodes, ...r.removedNodes].every((n) => n === bar)) return false;
            return true;
        });
        if (relevant) queueApply();
    });
    observer.observe(menu, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
    apply();
}

/** Re-apply after the setting changes in the drawer. */
export function applyWandTabs() {
    if (menu) apply();
}

export function initWandTabs() {
    const found = document.getElementById('extensionsMenu');
    if (found) {
        attach(found);
        return;
    }
    // The menu is normally there before extensions load; wait for it just in case.
    const watcher = new MutationObserver(() => {
        const el = document.getElementById('extensionsMenu');
        if (el) {
            watcher.disconnect();
            attach(el);
        }
    });
    watcher.observe(document.body, { childList: true });
    const { eventSource, eventTypes } = ctx();
    if (eventTypes.APP_READY) {
        eventSource.on(eventTypes.APP_READY, () => {
            const el = document.getElementById('extensionsMenu');
            if (el && el !== menu) {
                watcher.disconnect();
                attach(el);
            }
        });
    }
}
