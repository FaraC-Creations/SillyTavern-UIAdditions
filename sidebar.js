/**
 * Character sidebar tweaks, layered on SillyTavern's own list:
 *  - hide groups (and the "Show only groups" filter)
 *  - no pages: one scrolling list, with the search box moved into the toolbar
 *    row where the page controls were
 *  - clicking a character opens the pop-up editor instead of switching to their chat
 *    (3.1: also the open chat's own character and a group's members)
 *
 * Each can be turned off in Extensions → UI Additions.
 */

import * as Script from '../../../../script.js';
import { ctx, rootSettings, saveSettings } from './shared.js';
import { openCharacterEditor } from './character-editor.js';

const PER_PAGE_KEY = 'Characters_PerPage';
const ALL_ON_ONE_PAGE = 100000;
const SEARCH_FORM_KEY = 'characterSearchFormVisible';

function settings() {
    return rootSettings().sidebar;
}

function storage() {
    return ctx().accountStorage;
}

function reprint() {
    try {
        Script.printCharacters?.(false);
    } catch (error) {
        console.warn('[UI Additions] Could not redraw the character list', error);
    }
}

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

function applyHideGroups() {
    document.body.classList.toggle('uia-hide-groups', Boolean(settings().hideGroups));
}

// ---------------------------------------------------------------------------
// Pages and the search box
// ---------------------------------------------------------------------------

let searchHome = null; // where the search box lives normally: { parent, next }

function moveSearch(intoToolbar) {
    const input = document.getElementById('character_search_bar');
    const toolbar = document.getElementById('rm_print_characters_pagination');
    const form = document.getElementById('form_character_search_form');
    const toggle = document.getElementById('rm_button_search');
    if (!input || !toolbar || !form) return;

    if (!searchHome) searchHome = { parent: input.parentElement, next: input.nextSibling };

    if (intoToolbar) {
        if (input.parentElement !== toolbar) toolbar.append(input);
        input.classList.add('uia-search-in-toolbar');
        input.setAttribute('placeholder', 'Search characters…');
        form.classList.add('uia-hidden');
        toggle?.classList.add('uia-hidden');
    } else {
        if (input.parentElement !== searchHome.parent) searchHome.parent.insertBefore(input, searchHome.next?.parentNode === searchHome.parent ? searchHome.next : null);
        input.classList.remove('uia-search-in-toolbar');
        input.setAttribute('placeholder', 'Search...');
        form.classList.remove('uia-hidden');
        toggle?.classList.remove('uia-hidden');
        // Back to SillyTavern's own show/hide state for the search form.
        const visible = storage()?.getItem(SEARCH_FORM_KEY) === 'true';
        $(form).toggle(visible);
        toggle?.classList.toggle('active', visible);
    }
}

function applyPaging() {
    const s = settings();
    const store = storage();
    const paging = Boolean(s.paging);
    document.body.classList.toggle('uia-no-paging', !paging);

    if (store) {
        const current = store.getItem(PER_PAGE_KEY);
        if (!paging) {
            if (Number(current) !== ALL_ON_ONE_PAGE) {
                s.savedPerPage = current ?? null;
                saveSettings();
                store.setItem(PER_PAGE_KEY, String(ALL_ON_ONE_PAGE));
            }
        } else if (Number(current) === ALL_ON_ONE_PAGE) {
            if (s.savedPerPage && Number(s.savedPerPage) !== ALL_ON_ONE_PAGE) store.setItem(PER_PAGE_KEY, String(s.savedPerPage));
            else store.removeItem?.(PER_PAGE_KEY);
            s.savedPerPage = null;
            saveSettings();
        }
    }
    moveSearch(!paging);
}

// ---------------------------------------------------------------------------
// Clicks
// ---------------------------------------------------------------------------

function inBulkMode() {
    return Boolean(document.querySelector('.group_overlay_mode_select'));
}

function onClickCapture(event) {
    if (!settings().popupEditor) return;
    const block = event.target.closest?.('#rm_print_characters_block .character_select');
    if (!block || inBulkMode() || event.shiftKey || event.ctrlKey || event.metaKey) return;

    const c = ctx();
    const chid = Number(block.getAttribute('data-chid'));
    const avatar = c.characters[chid]?.avatar;
    if (!avatar) return;

    // Always the pop-up, also for the open chat's character or a group member: it keeps
    // SillyTavern's own editor in step (see character-editor.js), and offers that full editor.
    event.stopImmediatePropagation();
    event.preventDefault();
    void openCharacterEditor(avatar);
}

// ---------------------------------------------------------------------------
// Public
// ---------------------------------------------------------------------------

/** Re-apply all sidebar settings (called when they change in the drawer). */
export function applySidebar({ redraw = true } = {}) {
    applyHideGroups();
    applyPaging();
    if (redraw) reprint();
}

export function initSidebar() {
    document.addEventListener('click', onClickCapture, true);
    applySidebar({ redraw: false });

    const { eventSource, eventTypes } = ctx();
    const reapply = () => {
        applyHideGroups();
        if (!settings().paging) moveSearch(true);
    };
    if (eventTypes.APP_READY) {
        eventSource.on(eventTypes.APP_READY, () => {
            applySidebar({ redraw: false });
            // The list may have been drawn before our page size was set.
            if (!settings().paging) reprint();
        });
    }
    if (eventTypes.SETTINGS_LOADED) eventSource.on(eventTypes.SETTINGS_LOADED, reapply);
}
