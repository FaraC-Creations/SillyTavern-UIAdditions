/**
 * Lorebook panel — lists the always-active entries of the lorebooks that matter to the open
 * chat: its chat lorebook, the lorebooks of its characters (every member of a group) and of the
 * persona, and the active global lorebooks. Click the lorebook's name to switch between them;
 * the choice is remembered per chat.
 *
 * Always-active entries: Constant entries, and entries set up so they trigger on any text
 * (a keyword that is a regex matching anything, such as /.*\/, /.+/ or /^/, with no secondary keys,
 * no delay until recursion and no probability below 100 %). SillyTavern has no other
 * "always on" setting.
 *
 * - Each entry's toggle is its real enabled/disabled setting in the lorebook.
 * - Entries can be dragged onto each other to build a hierarchy up to three
 *   levels deep (parent, child, grandchild). The hierarchy is saved per
 *   lorebook in the extension's settings, never in the lorebook file.
 * - While a parent is off, its descendants are greyed out here and held back
 *   from replies: on each lorebook scan, their copies are marked disabled for
 *   that scan only. Their own saved setting is untouched.
 */

import * as WorldInfo from '../../../world-info.js';
import { ctx, panelSettings, rootSettings, saveSettings, applyPosition, clampPanel, makeMovable, applyChrome, toast, placeFloatingMenu, characterByAvatar } from './shared.js';
import { EXT, fw } from './fw.js';
import { PANEL_ID as GROUP_PANEL_ID } from './group-panel.js';

const KEY = 'lore';
const PANEL_ID = 'uia_lore_panel';
const MENU_ID = 'uia_lore_book_menu';
const MAX_DEPTH = 2; // 0 = top level, 1 = child, 2 = grandchild
const INDENT_EM = 1.35;

/** Current panel contents. books: the relevant lorebooks with always-active entries. */
let state = { book: null, entries: new Map(), tree: [], books: [] };
let refreshSeq = 0;
let refreshPending = false;
let drag = null;
let onVisibilityChanged = () => { };

// ---------------------------------------------------------------------------
// Lorebook data
// ---------------------------------------------------------------------------

/** Name of the lorebook bound to the open chat, or null. */
export function getChatBook() {
    const key = WorldInfo.METADATA_KEY ?? 'world_info';
    const name = ctx().chatMetadata?.[key];
    return typeof name === 'string' && name ? name : null;
}

/** A keyword regex that matches any text (SillyTavern's /pattern/flags form). */
function matchesAnything(key) {
    const m = String(key ?? '').trim().match(/^\/([\s\S]+)\/([a-z]*)$/);
    if (!m) return false;
    try {
        const rx = new RegExp(m[1], m[2].replace(/g/g, ''));
        return rx.test('x') && rx.test(' ') && rx.test('Some text.\nMore text');
    } catch {
        return false;
    }
}

/** Constant, or set up so it always triggers (see the header). */
function isConstant(entry) {
    if (!entry) return false;
    if (entry.constant === true) return true;
    if (entry.delayUntilRecursion) return false;
    if (entry.useProbability !== false && Number(entry.probability ?? 100) < 100) return false;
    const secondary = Array.isArray(entry.keysecondary) ? entry.keysecondary.filter((k) => String(k).trim()) : [];
    if (entry.selective && secondary.length) return false;
    return (Array.isArray(entry.key) ? entry.key : []).some(matchesAnything);
}

const KIND_LABEL = { chat: 'Chat lorebook', character: 'Character', persona: 'Persona', global: 'Global' };

/**
 * The lorebooks that matter to the open chat, in this order: the chat's lorebook, the
 * characters' (main and additional), the persona's, then the active global ones.
 * @returns {{ name: string, kinds: string[], who: string[] }[]} who: the characters it belongs to
 */
function relevantBooks() {
    const c = ctx();
    const names = new Set(Array.isArray(WorldInfo.world_names) ? WorldInfo.world_names : []);
    const out = new Map();
    const add = (name, kind, who = '') => {
        if (!name || !names.has(name)) return;
        if (!out.has(name)) out.set(name, { name, kinds: [], who: [] });
        const b = out.get(name);
        if (!b.kinds.includes(kind)) b.kinds.push(kind);
        if (who && !b.who.includes(who)) b.who.push(who);
    };
    if (!c.getCurrentChatId?.()) return [];
    add(getChatBook(), 'chat');
    const members = [];
    if (c.groupId !== undefined && c.groupId !== null && c.groupId !== '') {
        const group = c.groups?.find((g) => String(g.id) === String(c.groupId));
        for (const avatar of group?.members ?? []) {
            const ch = characterByAvatar(avatar);
            if (ch) members.push(ch);
        }
    } else if (c.characterId !== undefined && c.characterId !== null && c.characters[Number(c.characterId)]) {
        members.push(c.characters[Number(c.characterId)]);
    }
    for (const ch of members) {
        add(ch.data?.extensions?.world, 'character', ch.name);
        const file = String(ch.avatar || '').replace(/\.[^.]+$/, '');
        const extra = WorldInfo.world_info?.charLore?.find((e) => e?.name === file)?.extraBooks;
        for (const name of Array.isArray(extra) ? extra : []) add(name, 'character', ch.name);
    }
    const pu = c.powerUserSettings ?? {};
    add(pu.persona_description_lorebook || pu.persona_descriptions?.[c.userAvatar ?? '']?.lorebook, 'persona');
    for (const name of Array.isArray(WorldInfo.selected_world_info) ? WorldInfo.selected_world_info : []) add(name, 'global');
    return [...out.values()];
}

/** How a lorebook relates to the chat, e.g. "Character: Mira · Global". */
function bookLabel(book) {
    return book.kinds.map((k) => (k === 'character' && book.who.length ? `${KIND_LABEL[k]}: ${book.who.join(', ')}` : KIND_LABEL[k])).join(' · ');
}

/** The lorebook chosen in this chat (remembered in the chat's data). */
function chosenBook() {
    return fw().chat.chatData(EXT, { create: false }).loreBook ?? null;
}

function chooseBook(name) {
    fw().chat.chatData(EXT).loreBook = name;
    fw().chat.saveChatData();
    queueRefresh();
}

function entryName(entry) {
    const comment = String(entry?.comment ?? '').trim();
    if (comment) return comment;
    const keys = Array.isArray(entry?.key) ? entry.key.map(k => String(k).trim()).filter(Boolean) : [];
    if (keys.length) return keys.join(', ');
    return `Entry ${entry?.uid}`;
}

function sortKey(entry) {
    const index = Number(entry.displayIndex);
    return Number.isFinite(index) ? index : Number(entry.uid);
}

// ---------------------------------------------------------------------------
// Hierarchy tree: [{ uid, children: [...] }, ...] in panel order
// ---------------------------------------------------------------------------

/**
 * Make the saved tree match the lorebook's current constant entries:
 * drop entries that are gone or no longer constant (moving their children up
 * into their place), enforce the depth limit, and append new constant entries
 * at the end of the top level.
 */
function reconcileTree(book, entries) {
    const stored = rootSettings().loreTrees[book];
    const seen = new Set();

    const walk = (nodes, depth) => {
        const out = [];
        for (const node of Array.isArray(nodes) ? nodes : []) {
            const uid = Number(node?.uid);
            if (entries.has(uid) && !seen.has(uid)) {
                seen.add(uid);
                const children = walk(node.children, depth + 1);
                if (depth < MAX_DEPTH) {
                    out.push({ uid, children });
                } else {
                    out.push({ uid, children: [] }, ...children);
                }
            } else {
                out.push(...walk(node?.children, depth));
            }
        }
        return out;
    };

    const tree = walk(stored, 0);
    const added = [...entries.values()]
        .filter(e => !seen.has(Number(e.uid)))
        .sort((a, b) => sortKey(a) - sortKey(b));
    for (const entry of added) {
        tree.push({ uid: Number(entry.uid), children: [] });
    }

    if (JSON.stringify(tree) !== JSON.stringify(stored ?? [])) {
        saveTree(book, tree);
    }
    return tree;
}

function saveTree(book, tree) {
    const trees = rootSettings().loreTrees;
    if (tree.length) {
        trees[book] = tree; // order and nesting
    } else {
        delete trees[book];
    }
    saveSettings();
}

/** Visible rows in order: { uid, depth, parentUid, node }. */
function flatten(tree) {
    const rows = [];
    const walk = (nodes, depth, parentUid) => {
        for (const node of nodes) {
            rows.push({ uid: node.uid, depth, parentUid, node });
            walk(node.children, depth + 1, node.uid);
        }
    };
    walk(tree, 0, null);
    return rows;
}

/** Locate a node: { list, index, node, depth } or null. */
function findNode(tree, uid, depth = 0) {
    for (let i = 0; i < tree.length; i++) {
        if (tree[i].uid === uid) return { list: tree, index: i, node: tree[i], depth };
        const found = findNode(tree[i].children, uid, depth + 1);
        if (found) return found;
    }
    return null;
}

/** How many levels sit below this node (0 = no children). */
function subtreeHeight(node) {
    if (!node.children.length) return 0;
    return 1 + Math.max(...node.children.map(subtreeHeight));
}

function subtreeUids(node, out = new Set()) {
    out.add(node.uid);
    for (const child of node.children) subtreeUids(child, out);
    return out;
}

/**
 * For each uid: whether its own toggle is on, and whether an ancestor is off.
 * isOn(uid) decides an entry's own state.
 */
function computeStates(tree, isOn) {
    const states = new Map();
    const walk = (nodes, parentActive) => {
        for (const node of nodes) {
            const own = isOn(node.uid);
            states.set(node.uid, { own, blocked: !parentActive });
            walk(node.children, parentActive && own);
        }
    };
    walk(tree, true);
    return states;
}

// ---------------------------------------------------------------------------
// Holding back children of disabled parents (runs on every lorebook scan)
// ---------------------------------------------------------------------------

function onEntriesLoaded(payload) {
    try {
        for (const { name } of relevantBooks()) holdBack(name, payload);
    } catch (error) {
        console.error('[UI Additions] Lorebook hierarchy check failed', error);
    }
}

/** For one lorebook: marks the copies of entries under a disabled parent as disabled, for this scan only. */
function holdBack(book, payload) {
    {
        const tree = rootSettings().loreTrees[book];
        if (!Array.isArray(tree) || !tree.some(n => n.children?.length)) return;

        const copies = new Map();
        for (const list of [payload?.globalLore, payload?.characterLore, payload?.chatLore, payload?.personaLore]) {
            for (const entry of Array.isArray(list) ? list : []) {
                if (entry?.world !== book) continue;
                const uid = Number(entry.uid);
                if (!copies.has(uid)) copies.set(uid, []);
                copies.get(uid).push(entry);
            }
        }

        const held = [];
        const walk = (nodes, parentActive) => {
            for (const node of Array.isArray(nodes) ? nodes : []) {
                const uid = Number(node.uid);
                const list = copies.get(uid) ?? [];
                const entry = list[0];
                // An entry that is gone or no longer constant doesn't hold anything back.
                const ownOn = isConstant(entry) ? !entry.disable : true;
                if (!parentActive) {
                    for (const copy of list) {
                        if (!copy.disable) held.push(entryName(copy));
                        copy.disable = true;
                    }
                }
                walk(node.children, parentActive && ownOn);
            }
        };
        walk(tree, true);

        if (held.length) {
            console.debug(`[UI Additions] ${book}: held back ${held.length} lorebook entr${held.length === 1 ? 'y' : 'ies'} with a disabled parent:`, held);
        }
    }
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

async function toggleEntry(uid) {
    const book = state.book;
    if (!book) return;
    const c = ctx();
    try {
        const data = await c.loadWorldInfo(book); // a copy, safe to change
        const entry = data?.entries?.[uid];
        if (!entry) {
            toast.warning('That entry no longer exists.');
            queueRefresh();
            return;
        }
        entry.disable = !entry.disable;
        // Show the change right away; the save below refreshes again.
        const local = state.entries.get(uid);
        if (local) local.disable = entry.disable;
        render();
        await c.saveWorldInfo(book, data, true);
        // Keep the lorebook editor from saving its older copy over ours.
        c.reloadWorldInfoEditor?.(book, false);
    } catch (error) {
        console.error('[UI Additions] Could not save lorebook', error);
        toast.error('Could not save the lorebook. See the browser console for details.');
    }
    queueRefresh();
}

function openEditor(searchFor = '') {
    const book = state.book;
    if (!book) return;
    if (typeof WorldInfo.openWorldInfoEditor !== 'function') {
        toast.error('This SillyTavern version can\'t open the lorebook editor from here.');
        return;
    }
    WorldInfo.openWorldInfoEditor(book);
    // Opening the book clears the editor's search box, so fill it afterwards.
    const $search = $('#world_info_search');
    if (searchFor) {
        setTimeout(() => $search.val(searchFor).trigger('input'), 150);
    }
}

function commitTree(tree) {
    state.tree = tree;
    saveTree(state.book, tree);
    render();
}

/**
 * Move a node. target is one of:
 *   { type: 'into', uid }   — become the last child of uid
 *   { type: 'before', uid } — go just before uid, at its level
 *   { type: 'end' }         — go to the end of the top level
 */
function moveNode(uid, target) {
    const tree = structuredClone(state.tree);
    const from = findNode(tree, uid);
    if (!from) return;
    const [node] = from.list.splice(from.index, 1);

    if (target.type === 'into') {
        const parent = findNode(tree, target.uid);
        if (!parent) return;
        parent.node.children.push(node);
    } else if (target.type === 'before') {
        const sibling = findNode(tree, target.uid);
        if (!sibling) return;
        sibling.list.splice(sibling.index, 0, node);
    } else {
        tree.push(node);
    }
    commitTree(tree);
}

/** Can the node land at this level without going deeper than a grandchild? */
function fitsAt(level, node) {
    return level + subtreeHeight(node) <= MAX_DEPTH;
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

function ensurePanel() {
    let $panel = $(`#${PANEL_ID}`);
    if ($panel.length) return $panel;

    $panel = $(`
        <div id="${PANEL_ID}" class="uia-panel ulb-panel" role="dialog" aria-label="Lorebook entries">
            <div class="gto-header" title="Drag to move">
                <span class="gto-title fa-solid fa-book-atlas"></span>
                <button type="button" class="gto-title-text ulb-book" aria-haspopup="menu" aria-expanded="false"><span class="ulb-book-name"></span><span class="ulb-book-caret fa-solid fa-caret-down" aria-hidden="true"></span></button>
                <button type="button" class="gto-icon-btn ulb-open-book fa-solid fa-pen-to-square" title="Open this lorebook in the editor"></button>
                <button type="button" class="gto-icon-btn gto-collapse fa-solid fa-chevron-up" title="Collapse"></button>
                <button type="button" class="gto-icon-btn gto-close fa-solid fa-xmark" title="Hide panel (reopen from the Extensions menu)"></button>
            </div>
            <div class="gto-body">
                <ul class="ulb-list"></ul>
                <div class="ulb-drop-line" hidden></div>
            </div>
        </div>
    `);
    $('body').append($panel);

    $panel.on('click', '.gto-collapse', () => {
        const s = panelSettings(KEY);
        s.collapsed = !s.collapsed;
        saveSettings();
        render();
        clampPanel($panel[0]);
    });
    $panel.on('click', '.gto-close', () => {
        panelSettings(KEY).visible = false;
        saveSettings();
        onVisibilityChanged();
        render();
    });
    $panel.on('click', '.ulb-open-book', () => openEditor());
    $panel.on('click', '.ulb-book', (event) => { event.stopPropagation(); toggleBookMenu(); });
    // The lorebook menu floats over the page (outside the panel, so the panel doesn't clip it).
    const $menu = $(`<div id="${MENU_ID}" class="gto-mode-menu ulb-book-menu uia-floating-menu" role="menu" hidden></div>`).appendTo(document.body);
    $menu.on('click', '.ulb-book-option', function () {
        closeBookMenu();
        chooseBook(String($(this).attr('data-book')));
    });
    $(document).on('pointerdown', (event) => {
        if (!$(event.target).closest(`#${MENU_ID}, #${PANEL_ID} .ulb-book`).length) closeBookMenu();
    });
    $(document).on('keydown', (event) => {
        if (event.key === 'Escape' && !$(`#${MENU_ID}`).prop('hidden')) {
            closeBookMenu();
            $panel.find('.ulb-book').trigger('focus');
        }
    });
    $(window).on('resize', closeBookMenu);
    $panel.on('click', '.ulb-open-entry', function () {
        const uid = Number($(this).closest('.ulb-entry').attr('data-uid'));
        const entry = state.entries.get(uid);
        openEditor(entry ? entryName(entry) : '');
    });
    $panel.on('click', '.ulb-toggle', function () {
        toggleEntry(Number($(this).closest('.ulb-entry').attr('data-uid')));
    });
    $panel.on('pointerdown', '.ulb-handle', onHandlePointerDown);
    $panel.on('keydown', '.ulb-handle', onHandleKeyDown);

    makeMovable($panel[0], KEY, closeBookMenu);
    return $panel;
}

// --- Lorebook menu ---------------------------------------------------------

function closeBookMenu() {
    const $panel = $(`#${PANEL_ID}`);
    $(`#${MENU_ID}`).prop('hidden', true);
    $panel.find('.ulb-book').attr('aria-expanded', 'false');
}

function toggleBookMenu() {
    const $panel = $(`#${PANEL_ID}`);
    const $menu = $(`#${MENU_ID}`);
    if (!$menu.prop('hidden') || state.books.length < 2) { closeBookMenu(); return; }
    $menu.empty();
    for (const book of state.books) {
        const selected = book.name === state.book;
        const $option = $('<button type="button" class="gto-mode-option ulb-book-option" role="menuitemradio"></button>')
            .attr('data-book', book.name)
            .attr('aria-checked', String(selected))
            .toggleClass('gto-selected', selected);
        $('<span class="gto-mode-check fa-solid"></span>').toggleClass('fa-check', selected).appendTo($option);
        const $text = $('<span class="gto-mode-text"></span>').appendTo($option);
        $('<span class="gto-mode-name"></span>').text(book.name).appendTo($text);
        $('<span class="gto-mode-desc"></span>').text(`${bookLabel(book)} · ${book.count} entr${book.count === 1 ? 'y' : 'ies'}`).appendTo($text);
        $menu.append($option);
    }
    placeFloatingMenu($menu[0], $panel.find('.ulb-book')[0], $panel[0]);
    $panel.find('.ulb-book').attr('aria-expanded', 'true');
    $menu.find('.gto-selected').trigger('focus');
}

function defaultPosition(panel) {
    const width = panel.offsetWidth || 280;
    const groupPanel = document.getElementById(GROUP_PANEL_ID);
    const groupVisible = groupPanel && groupPanel.style.display !== 'none' && groupPanel.offsetWidth > 0;
    if (groupVisible) {
        // Sit to the left of the group panel so they don't overlap.
        const rect = groupPanel.getBoundingClientRect();
        const left = rect.left - width - 12;
        if (left >= 0) return { left, top: rect.top };
        return { left: rect.left, top: rect.bottom + 12 };
    }
    return { left: window.innerWidth - width - 16, top: 64 };
}

function hide() {
    $(`#${PANEL_ID}`).hide();
}

function render() {
    const $panel = ensurePanel();
    const s = panelSettings(KEY);
    if (!state.book || !state.entries.size || !s.visible) {
        hide();
        return;
    }

    $panel.show();
    applyChrome($panel, KEY);
    applyPosition($panel[0], KEY, defaultPosition);

    const current = state.books.find((b) => b.name === state.book);
    const several = state.books.length > 1;
    $panel.find('.ulb-book-name').text(state.book);
    $panel.find('.ulb-book-caret').toggle(several);
    const shared = current && !(current.kinds.length === 1 && current.kinds[0] === 'chat');
    $panel.find('.ulb-book').prop('disabled', !several).attr('title', `${current ? bookLabel(current) : 'Lorebook'}: ${state.book}${several ? ' — click to switch lorebooks' : ''}${shared ? '. Changes made here affect this lorebook everywhere.' : ''}`);


    if (drag) return; // don't rebuild under the pointer

    const states = computeStates(state.tree, uid => !state.entries.get(uid)?.disable);
    const $list = $panel.find('.ulb-list').empty();

    for (const row of flatten(state.tree)) {
        const entry = state.entries.get(row.uid);
        if (!entry) continue;
        const { own, blocked } = states.get(row.uid);
        const name = entryName(entry);

        const $item = $('<li class="ulb-entry"></li>')
            .attr('data-uid', row.uid)
            .attr('data-depth', row.depth)
            .css('padding-left', `${0.25 + row.depth * INDENT_EM}em`)
            .toggleClass('ulb-off', !own)
            .toggleClass('ulb-blocked', blocked)
            .toggleClass('ulb-has-children', row.node.children.length > 0);

        $('<span class="gto-handle ulb-handle fa-solid fa-grip-vertical" tabindex="0" role="button"></span>')
            .attr('title', 'Drag to reorder, or drop onto another entry to nest it. Keyboard: ↑/↓ move, → nest, ← un-nest')
            .attr('aria-label', `Move ${name}`)
            .appendTo($item);
        if (row.depth > 0) {
            $('<span class="ulb-branch" aria-hidden="true">↳</span>').appendTo($item);
        }
        $('<span class="ulb-name"></span>').text(name).attr('title', name).appendTo($item);
        $('<button type="button" class="gto-icon-btn ulb-open-entry fa-solid fa-magnifying-glass"></button>')
            .attr('title', `Find "${name}" in the lorebook editor`)
            .appendTo($item);

        let title;
        if (blocked) {
            title = own
                ? `${name} is on, but held back because an entry above it is off`
                : `${name} is off (and an entry above it is off too)`;
        } else {
            title = own ? `${name} is on — click to turn off` : `${name} is off — click to turn on`;
        }
        $('<button type="button" class="gto-icon-btn gto-toggle ulb-toggle fa-solid"></button>')
            .addClass(own ? 'fa-toggle-on' : 'fa-toggle-off')
            .attr('title', title)
            .attr('aria-pressed', String(own))
            .appendTo($item);

        $list.append($item);
    }
}

// --- Drag and drop ----------------------------------------------------------

function onHandlePointerDown(event) {
    const native = event.originalEvent ?? event;
    if (native.button !== undefined && native.button !== 0) return;

    const handle = event.currentTarget;
    const item = handle.closest('.ulb-entry');
    const list = item?.parentElement;
    const body = list?.parentElement;
    if (!item || !list) return;

    const uid = Number(item.getAttribute('data-uid'));
    const found = findNode(state.tree, uid);
    if (!found) return;

    native.preventDefault();
    const moving = subtreeUids(found.node);
    const rows = [...list.querySelectorAll('.ulb-entry')];
    for (const row of rows) {
        if (moving.has(Number(row.getAttribute('data-uid')))) row.classList.add('ulb-dragging');
    }

    const line = body.querySelector('.ulb-drop-line');
    const pointerId = native.pointerId;
    drag = { uid, node: found.node, target: null };
    let moved = false;

    const clearTarget = () => {
        for (const row of rows) row.classList.remove('ulb-drop-target');
        line.hidden = true;
        drag.target = null;
    };

    const showLine = (top, depth) => {
        line.style.top = `${top - body.getBoundingClientRect().top + body.scrollTop - 1}px`;
        line.style.left = `${0.25 + depth * INDENT_EM + 1.4}em`;
        line.hidden = false;
    };

    const onMove = (ev) => {
        if (ev.pointerId !== pointerId) return;
        ev.preventDefault();
        moved = true;
        autoScroll(body, ev.clientY);
        clearTarget();

        const candidates = rows.filter(r => !moving.has(Number(r.getAttribute('data-uid'))));
        if (!candidates.length) return;
        const y = ev.clientY;
        const info = (row) => ({
            uid: Number(row.getAttribute('data-uid')),
            depth: Number(row.getAttribute('data-depth')),
        });

        let target = null;
        let lineAt = null;
        for (let i = 0; i < candidates.length; i++) {
            const row = candidates[i];
            const rect = row.getBoundingClientRect();
            if (y < rect.top) {
                // In a gap above this row.
                target = { type: 'before', ...info(row) };
                lineAt = rect.top;
                break;
            }
            if (y <= rect.bottom) {
                const rel = (y - rect.top) / rect.height;
                if (rel < 0.25) {
                    target = { type: 'before', ...info(row) };
                    lineAt = rect.top;
                } else if (rel > 0.75) {
                    const next = candidates[i + 1];
                    target = next ? { type: 'before', ...info(next) } : { type: 'end', depth: 0 };
                    lineAt = rect.bottom;
                } else {
                    target = { type: 'into', ...info(row) };
                    drag.intoRow = row;
                }
                break;
            }
        }
        if (!target) {
            target = { type: 'end', depth: 0 };
            lineAt = candidates.at(-1).getBoundingClientRect().bottom;
        }

        if (target.type === 'into') {
            if (target.depth < MAX_DEPTH && fitsAt(target.depth + 1, drag.node)) {
                drag.intoRow.classList.add('ulb-drop-target');
                drag.target = target;
            }
        } else if (fitsAt(target.depth, drag.node)) {
            showLine(lineAt, target.depth);
            drag.target = target;
        }
    };

    const onEnd = (ev) => {
        if (ev.pointerId !== pointerId) return;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onEnd);
        window.removeEventListener('pointercancel', onEnd);
        const target = ev.type === 'pointerup' && moved ? drag.target : null;
        for (const row of rows) row.classList.remove('ulb-dragging', 'ulb-drop-target');
        line.hidden = true;
        drag = null;
        if (target) {
            moveNode(uid, target);
        } else {
            render();
        }
    };

    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
}

function autoScroll(body, y) {
    const rect = body.getBoundingClientRect();
    const edge = 28;
    if (y < rect.top + edge) body.scrollTop -= 10;
    else if (y > rect.bottom - edge) body.scrollTop += 10;
}

function onHandleKeyDown(event) {
    const keys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const uid = Number(event.currentTarget.closest('.ulb-entry').getAttribute('data-uid'));
    const tree = structuredClone(state.tree);
    const at = findNode(tree, uid);
    if (!at) return;
    const { list, index, node, depth } = at;

    if (event.key === 'ArrowUp' && index > 0) {
        list.splice(index, 1);
        list.splice(index - 1, 0, node);
    } else if (event.key === 'ArrowDown' && index < list.length - 1) {
        list.splice(index, 1);
        list.splice(index + 1, 0, node);
    } else if (event.key === 'ArrowRight' && index > 0 && fitsAt(depth + 1, node)) {
        // Nest under the entry above (at the same level).
        list.splice(index, 1);
        list[index - 1].children.push(node);
    } else if (event.key === 'ArrowLeft' && depth > 0) {
        // Un-nest: go just after the current parent.
        const parentRow = flatten(tree).find(r => r.node.children === list);
        const parent = parentRow && findNode(tree, parentRow.uid);
        if (!parent) return;
        list.splice(index, 1);
        parent.list.splice(parent.index + 1, 0, node);
    } else {
        return;
    }
    commitTree(tree);
    requestAnimationFrame(() => {
        $(`#${PANEL_ID} .ulb-entry[data-uid="${uid}"] .ulb-handle`).trigger('focus');
    });
}

// ---------------------------------------------------------------------------
// Refresh
// ---------------------------------------------------------------------------

async function refresh() {
    const seq = ++refreshSeq;
    const relevant = relevantBooks();
    // Each relevant lorebook's always-active entries (lorebooks without any aren't offered).
    const loaded = [];
    for (const book of relevant) {
        let data = null;
        try {
            data = await ctx().loadWorldInfo(book.name);
        } catch (error) {
            console.warn(`[UI Additions] Could not load lorebook ${book.name}`, error);
        }
        if (seq !== refreshSeq) return; // a newer refresh started
        const entries = new Map();
        for (const entry of Object.values(data?.entries ?? {})) {
            if (isConstant(entry)) entries.set(Number(entry.uid), entry);
        }
        if (entries.size) loaded.push({ ...book, count: entries.size, entries });
    }
    lastSignature = signature();
    const pick = loaded.find((b) => b.name === chosenBook()) ?? loaded.find((b) => b.kinds.includes('chat')) ?? loaded[0];
    if (!pick) {
        state = { book: null, entries: new Map(), tree: [], books: [] };
        render();
        return;
    }
    const tree = reconcileTree(pick.name, pick.entries);
    state = { book: pick.name, entries: pick.entries, tree, books: loaded.map(({ entries: _e, ...b }) => b) };
    render();
}

/** What the relevant lorebooks are, to notice changes that fire no event. */
let lastSignature = '';
function signature() {
    return JSON.stringify(relevantBooks().map((b) => [b.name, b.kinds]));
}

function queueRefresh() {
    if (refreshPending) return;
    refreshPending = true;
    setTimeout(() => {
        refreshPending = false;
        refresh();
    }, 50);
}

/** True when the panel would show if visible (used by the Extensions menu). */
export function loreAvailable() {
    return Boolean(state.book && state.entries.size);
}

export function renderLorePanel() {
    render();
    clampPanel(document.getElementById(PANEL_ID));
}

export function setLoreVisibilityListener(fn) {
    onVisibilityChanged = fn;
}

export function initLorePanel() {
    ensurePanel();
    const { eventSource, eventTypes } = ctx();
    const on = (name, handler) => {
        if (eventTypes[name]) eventSource.on(eventTypes[name], handler);
    };

    on('CHAT_CHANGED', queueRefresh);
    on('GROUP_UPDATED', queueRefresh);
    on('CHARACTER_EDITED', queueRefresh);
    on('PERSONA_CHANGED', queueRefresh);
    on('WORLDINFO_SETTINGS_UPDATED', queueRefresh);
    on('WORLDINFO_UPDATED', (name) => {
        if (!name || relevantBooks().some((b) => b.name === name)) queueRefresh();
    });
    on('WORLDINFO_ENTRIES_LOADED', onEntriesLoaded);

    // Binding lorebooks or switching global ones doesn't always fire an event; check now and then.
    setInterval(() => {
        if (!document.hidden && signature() !== lastSignature) queueRefresh();
    }, 1500);

    refresh();
}
