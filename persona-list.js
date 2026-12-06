/**
 * Persona list tweaks, layered on SillyTavern's own Persona Management panel:
 *  - no pages: one scrolling list (as UI Additions does for characters); pages can be turned
 *    back on
 *  - pop-up mode (off by default; for phones and small screens): the details column is hidden.
 *    One click selects a persona, as always; a second click on the selected persona (or a quick
 *    double-click) opens a pop-up holding SillyTavern's own persona details (name and buttons,
 *    description, position, connections, global settings), so everything works and saves exactly
 *    as in the panel. They go back into the panel when the pop-up closes.
 *
 * Each can be turned off in Extensions → UI Additions → Persona list.
 */

import * as Personas from '../../../personas.js';
import { ctx, rootSettings, saveSettings, makeRoot, showPopup, h } from './shared.js';
import { fw } from './fw.js';

const PER_PAGE_KEY = 'Personas_PerPage';
const ALL_ON_ONE_PAGE = 100000;
const DOUBLE_CLICK_MS = 450;

const settings = () => rootSettings().sidebar;

/** SillyTavern's persona list, drawn again (its sort-order change does that, keeping the order). */
function redrawPersonas() {
    try {
        if (typeof Personas.getUserAvatars === 'function') {
            void Personas.getUserAvatars(true, Personas.user_avatar);
            return;
        }
        const sort = document.getElementById('persona_sort_order');
        if (sort) $(sort).trigger('change');
    } catch (error) {
        console.warn('[UI Additions] Could not redraw the persona list', error);
    }
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

function applyPersonaPaging({ redraw = true } = {}) {
    const s = settings();
    const store = ctx().accountStorage;
    const paging = Boolean(s.personaPaging);
    document.body.classList.toggle('uia-persona-one-list', !paging);
    if (!store) return;
    const current = store.getItem(PER_PAGE_KEY);
    let changed = false;
    if (!paging) {
        if (Number(current) !== ALL_ON_ONE_PAGE) {
            s.savedPersonaPerPage = current ?? null;
            saveSettings();
            store.setItem(PER_PAGE_KEY, String(ALL_ON_ONE_PAGE));
            changed = true;
        }
    } else if (Number(current) === ALL_ON_ONE_PAGE) {
        if (s.savedPersonaPerPage && Number(s.savedPersonaPerPage) !== ALL_ON_ONE_PAGE) store.setItem(PER_PAGE_KEY, String(s.savedPersonaPerPage));
        else store.removeItem?.(PER_PAGE_KEY);
        s.savedPersonaPerPage = null;
        saveSettings();
        changed = true;
    }
    if (changed && redraw) redrawPersonas();
}

// ---------------------------------------------------------------------------
// Pop-up mode
// ---------------------------------------------------------------------------

let last = { id: null, time: 0 };
let open = null; // the open pop-up: { restore }

const currentPersona = () => Personas.user_avatar ?? ctx().userAvatar ?? null;

function onClickCapture(event) {
    if (!settings().personaPopup) return;
    const item = event.target.closest?.('#user_avatar_block .avatar-container');
    if (!item || event.target.closest?.('button, input, select, a')) return;
    const id = item.getAttribute('data-avatar-id');
    if (!id) return;
    const now = Date.now();
    const quick = last.id === id && now - last.time < DOUBLE_CLICK_MS;
    const selected = id === currentPersona();
    last = { id, time: now };
    // First click: SillyTavern selects the persona, as always.
    if (!quick && !selected) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    last = { id: null, time: 0 };
    void openPersonaPopup();
}

/** Moves SillyTavern's persona details into a pop-up, and back when it closes. */
async function openPersonaPopup() {
    if (open) return;
    const c = ctx();
    const current = document.querySelector('#persona-management-block .persona_management_current_persona');
    if (!current) return;
    const global = document.querySelector('#persona-management-block .persona_management_global_settings');
    const moved = [current, global].filter(Boolean).map((node) => ({ node, parent: node.parentNode, next: node.nextSibling }));

    const content = makeRoot('uia-dialog uia-persona-pop');
    const globalBox = global ? h('details', { class: 'uia-persona-pop-global' }, h('summary', { text: 'Global persona settings' })) : null;
    content.append(fw().dialogs.dialogHeader('Persona'), current, globalBox);
    if (global) globalBox.append(global);

    const restore = () => {
        // Back where they were, in the panel (in reverse, so each "next" is still in place).
        for (const { node, parent, next } of [...moved].reverse()) {
            if (!parent) continue;
            if (next && next.parentNode === parent) parent.insertBefore(node, next);
            else parent.append(node);
        }
        open = null;
    };
    open = { restore };
    const popup = new c.Popup(content, c.POPUP_TYPE.TEXT, '', {
        okButton: false, cancelButton: false, wide: true, allowVerticalScrolling: true, leftAlign: true,
    });
    try {
        await showPopup(popup, 'persona');
    } finally {
        restore();
    }
}

function applyPersonaPopupMode() {
    document.body.classList.toggle('uia-persona-popup-mode', Boolean(settings().personaPopup));
}

// ---------------------------------------------------------------------------
// Public
// ---------------------------------------------------------------------------

/** Re-apply the persona list settings (called when they change in the drawer). */
export function applyPersonaList() {
    applyPersonaPaging();
    applyPersonaPopupMode();
}

export function initPersonaList() {
    document.addEventListener('click', onClickCapture, true);
    applyPersonaPaging({ redraw: false });
    applyPersonaPopupMode();
    const { eventSource, eventTypes } = ctx();
    if (eventTypes.APP_READY) {
        eventSource.on(eventTypes.APP_READY, () => {
            // The list may have been drawn before our page size was set.
            if (!settings().personaPaging) redrawPersonas();
        });
    }
}
