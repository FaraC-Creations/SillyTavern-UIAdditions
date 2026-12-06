/**
 * Group turn order panel — a floating, collapsible, movable panel for group chats.
 *
 * Shows every member of the current group with avatar and name. Members can be
 * enabled/disabled, dragged into a new order, added and removed, and the group's
 * reply strategy can be picked from the header. Changes are written straight into
 * the group (group.members, group.disabled_members, group.activation_strategy),
 * so SillyTavern's own group logic decides who replies.
 */

// Namespace import: a missing export is just `undefined` instead of a load error.
import * as GroupChats from '../../../group-chats.js';
import { ctx, panelSettings, saveSettings, applyPosition, clampPanel, makeMovable, applyChrome, toast, makeRoot, showPopup, placeFloatingMenu } from './shared.js';
import { EXT, fw } from './fw.js';
import { openCharacterEditor } from './character-editor.js';

const KEY = 'group';
export const PANEL_ID = 'gto_panel';
const MENU_ID = 'gto_mode_menu';
const DEFAULT_AVATAR = 'img/ai4.png';

const STRATEGY = Object.freeze({
    NATURAL: GroupChats.group_activation_strategy?.NATURAL ?? 0,
    LIST: GroupChats.group_activation_strategy?.LIST ?? 1,
    MANUAL: GroupChats.group_activation_strategy?.MANUAL ?? 2,
    POOLED: GroupChats.group_activation_strategy?.POOLED ?? 3,
});

const STRATEGY_NAMES = {
    [STRATEGY.NATURAL]: 'Natural',
    [STRATEGY.LIST]: 'List',
    [STRATEGY.MANUAL]: 'Manual',
    [STRATEGY.POOLED]: 'Pooled',
};

// Same order as SillyTavern's own dropdown.
const STRATEGY_MENU = [
    { value: STRATEGY.MANUAL, description: 'No one replies automatically. Use the speech bubbles.' },
    { value: STRATEGY.NATURAL, description: 'Mentioned members reply, plus others by talkativeness.' },
    { value: STRATEGY.LIST, description: 'Every enabled member replies, top to bottom.' },
    { value: STRATEGY.POOLED, description: 'One member who hasn\'t spoken since your message replies.' },
];

let speakingAvatar = null;
// "Everyone reply" run: { avatars, index, cancelled, groupId, chatId } while running.
let roundRun = null;
let reorderInProgress = false;
let renderPending = false;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function settings() {
    return panelSettings(KEY);
}

/** The group currently open in chat, or null. */
function getCurrentGroup() {
    const c = ctx();
    if (c.groupId === undefined || c.groupId === null || c.groupId === '') return null;
    const group = c.groups?.find(g => String(g.id) === String(c.groupId)) ?? null;
    if (group) {
        if (!Array.isArray(group.members)) group.members = [];
        if (!Array.isArray(group.disabled_members)) group.disabled_members = [];
    }
    return group;
}

function findCharacterIndex(avatar) {
    return ctx().characters.findIndex(ch => ch?.avatar === avatar);
}

function displayName(avatar) {
    const chid = findCharacterIndex(avatar);
    return chid === -1 ? avatar : (ctx().characters[chid].name ?? avatar);
}

function isGenerating() {
    return Boolean(GroupChats.is_group_generating);
}

function getStrategy(group) {
    const value = Number(group.activation_strategy);
    return Number.isFinite(value) ? value : STRATEGY.NATURAL;
}

function queueRender() {
    if (renderPending) return;
    renderPending = true;
    requestAnimationFrame(() => {
        renderPending = false;
        render();
    });
}

// ---------------------------------------------------------------------------
// Saving changes to the group
// ---------------------------------------------------------------------------

/**
 * Apply a change to the group, save it the same way the native group editor
 * does, and refresh both UIs.
 */
async function commit(group, mutate) {
    mutate(group);

    try {
        if (typeof GroupChats.editGroup !== 'function') {
            throw new Error('editGroup is not available in this SillyTavern version');
        }
        await GroupChats.editGroup(group.id, true, false);
    } catch (error) {
        console.error('[UI Additions] Failed to save group', error);
        toast.error('Could not save the group. See the browser console for details.');
    }

    syncNativeGroupEditor(group);

    try {
        const c = ctx();
        await c.eventSource.emit(c.eventTypes.GROUP_UPDATED);
    } catch (error) {
        console.warn('[UI Additions] GROUP_UPDATED emit failed', error);
    }

    queueRender();
}

/**
 * Keep SillyTavern's group editor in step with the panel.
 *
 * If the editor is on screen for this group, ask SillyTavern to redraw it
 * (members, candidates, strategy, avatar preview). Otherwise patch the rendered
 * rows in place; SillyTavern redraws everything when the editor is next opened.
 */
function syncNativeGroupEditor(group) {
    if (String(GroupChats.openGroupId) !== String(group.id)) return;

    const editorVisible = $('#rm_group_chats_block').is(':visible');
    if (editorVisible && typeof GroupChats.select_group_chats === 'function') {
        try {
            GroupChats.select_group_chats(group.id, true);
            return;
        } catch (error) {
            console.warn('[UI Additions] Could not redraw group editor', error);
        }
    }

    const $strategy = $('#rm_group_activation_strategy');
    if ($strategy.length) {
        $strategy.val(String(getStrategy(group)));
    }

    const $rows = $('#rm_group_members .group_member');
    if (!$rows.length) return;

    $rows.each(function () {
        const id = $(this).data('id');
        $(this).toggleClass('disabled', group.disabled_members.includes(id));
    });

    const sorted = $rows.toArray().sort((a, b) =>
        group.members.indexOf($(a).data('id')) - group.members.indexOf($(b).data('id')));
    $rows.first().parent().append(sorted);
}

async function toggleMember(avatar) {
    const group = getCurrentGroup();
    if (!group) return;
    await commit(group, g => {
        const index = g.disabled_members.indexOf(avatar);
        if (index === -1) {
            g.disabled_members.push(avatar);
        } else {
            g.disabled_members.splice(index, 1);
        }
    });
}

async function applyOrder(newOrder) {
    const group = getCurrentGroup();
    if (!group) return;
    // Keep only real members, and append any member the panel didn't know about.
    const order = newOrder.filter(a => group.members.includes(a));
    for (const avatar of group.members) {
        if (!order.includes(avatar)) order.push(avatar);
    }
    const unchanged = order.length === group.members.length && order.every((a, i) => a === group.members[i]);
    if (unchanged) {
        queueRender();
        return;
    }
    await commit(group, g => {
        g.members.splice(0, g.members.length, ...order);
    });
}

async function setStrategy(value) {
    const group = getCurrentGroup();
    if (!group || getStrategy(group) === value) {
        queueRender();
        return;
    }
    await commit(group, g => {
        g.activation_strategy = value;
    });
}

function confirmRemove(name) {
    return fw().dialogs.confirm(EXT, `Remove ${name} from the group?`, 'Their past messages stay in the chat. You can add them back later.', { okButton: 'Remove', danger: true });
}

async function removeMember(avatar) {
    const group = getCurrentGroup();
    if (!group || !group.members.includes(avatar)) return;
    if (!await confirmRemove(displayName(avatar))) return;
    await commit(group, g => {
        const index = g.members.indexOf(avatar);
        if (index !== -1) g.members.splice(index, 1);
        // Forget their disabled state so re-adding starts them enabled.
        const disabledIndex = g.disabled_members.indexOf(avatar);
        if (disabledIndex !== -1) g.disabled_members.splice(disabledIndex, 1);
    });
}

async function addMember(avatar) {
    const group = getCurrentGroup();
    if (!group || group.members.includes(avatar)) return;
    group.members.push(avatar);
    const disabledIndex = group.disabled_members.indexOf(avatar);
    if (disabledIndex !== -1) group.disabled_members.splice(disabledIndex, 1);
    // Make sure the new member's full card is loaded, as the native editor does.
    try {
        await GroupChats.unshallowGroupMembers?.(group.id);
    } catch (error) {
        console.warn('[UI Additions] Could not load full character data', error);
    }
    await commit(group, () => { });
}

async function speakNow(avatar) {
    if (isGenerating()) {
        toast.warning('Wait for the current reply to finish.');
        return;
    }
    const chid = findCharacterIndex(avatar);
    if (chid === -1) return;
    try {
        await ctx().generate('normal', { force_chid: chid });
    } catch (error) {
        console.error('[UI Additions] Generate failed', error);
    }
}

// ---------------------------------------------------------------------------
// "Everyone reply": each enabled member replies once, in panel order,
// whatever the group's strategy. Uses the same single-member generation as the
// speech bubbles (and SillyTavern's own /trigger), one after another.
// ---------------------------------------------------------------------------

function waitUntilIdle(timeoutMs = 15000) {
    return new Promise((resolve) => {
        const start = Date.now();
        const tick = () => {
            if (!isGenerating() || Date.now() - start > timeoutMs) {
                resolve(!isGenerating());
            } else {
                setTimeout(tick, 100);
            }
        };
        tick();
    });
}

function roundIsStale(run) {
    const c = ctx();
    return run.cancelled
        || String(c.groupId) !== String(run.groupId)
        || c.getCurrentChatId?.() !== run.chatId;
}

async function runEveryone() {
    if (roundRun) return;
    const group = getCurrentGroup();
    if (!group) return;

    const avatars = group.members.filter(a => !group.disabled_members.includes(a) && findCharacterIndex(a) !== -1);
    if (!avatars.length) {
        toast.info('No one is switched on.');
        return;
    }
    if (isGenerating()) {
        toast.warning('Wait for the current reply to finish.');
        return;
    }

    const c = ctx();
    const run = { avatars, index: 0, cancelled: false, groupId: group.id, chatId: c.getCurrentChatId?.() };
    roundRun = run;
    queueRender();

    try {
        for (; run.index < avatars.length; run.index++) {
            if (roundIsStale(run)) break;
            if (!await waitUntilIdle()) {
                toast.warning('Another reply is still running, so the round stopped.');
                break;
            }
            if (roundIsStale(run)) break;

            const avatar = avatars[run.index];
            const chid = findCharacterIndex(avatar);
            if (chid === -1) continue; // deleted mid-round
            queueRender();

            const before = ctx().chat?.length ?? 0;
            await ctx().generate('normal', { force_chid: chid });
            if (roundIsStale(run)) break;

            // Nothing added: an API error or similar. Don't keep hammering.
            if ((ctx().chat?.length ?? 0) === before) {
                toast.warning(`${displayName(avatar)} didn't reply, so the round stopped.`);
                break;
            }
        }
    } catch (error) {
        console.error('[UI Additions] Round failed', error);
        toast.error('The round stopped because of an error. See the browser console.');
    } finally {
        if (roundRun === run) roundRun = null;
        queueRender();
    }
}

function stopEveryone() {
    if (!roundRun) return;
    roundRun.cancelled = true;
    try {
        ctx().stopGeneration?.();
    } catch (error) {
        console.warn('[UI Additions] stopGeneration failed', error);
    }
    queueRender();
}

// ---------------------------------------------------------------------------
// Add-member popup
// ---------------------------------------------------------------------------

async function openAddMemberPopup() {
    const group = getCurrentGroup();
    if (!group) return;
    const c = ctx();
    const { Popup, POPUP_TYPE } = c;

    const $content = $(makeRoot('gto-picker')).append(`
            <h3 class="gto-picker-title">Add to group</h3>
            <input type="search" class="text_pole gto-picker-search" placeholder="Search characters…" aria-label="Search characters">
            <div class="gto-picker-list" role="list"></div>
            <div class="gto-picker-empty"></div>
    `);
    const $search = $content.find('.gto-picker-search');
    const $list = $content.find('.gto-picker-list');
    const $empty = $content.find('.gto-picker-empty');

    const renderList = () => {
        const current = getCurrentGroup();
        const query = String($search.val() ?? '').trim().toLowerCase();
        const candidates = c.characters
            .filter(ch => ch?.avatar && !current?.members.includes(ch.avatar))
            .filter(ch => !query || String(ch.name ?? '').toLowerCase().includes(query))
            .sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''), undefined, { sensitivity: 'base' }));

        $list.empty();
        for (const ch of candidates) {
            const $row = $('<button type="button" class="gto-picker-item" role="listitem"></button>')
                .attr('data-avatar', ch.avatar)
                .attr('title', `Add ${ch.name} to the end of the order`);
            $('<img class="gto-avatar" alt="" draggable="false" loading="lazy">')
                .attr('src', c.getThumbnailUrl('avatar', ch.avatar))
                .appendTo($row);
            $('<span class="gto-name"></span>').text(ch.name ?? ch.avatar).appendTo($row);
            $('<span class="gto-picker-add fa-solid fa-plus"></span>').appendTo($row);
            $list.append($row);
        }

        const everyone = c.characters.filter(ch => ch?.avatar).every(ch => current?.members.includes(ch.avatar));
        $empty.text(everyone ? 'Every character is already in this group.' : (candidates.length ? '' : 'No characters match.'))
            .toggle(!candidates.length);
    };

    $search.on('input', renderList);
    $list.on('click', '.gto-picker-item', async function () {
        const avatar = String($(this).attr('data-avatar'));
        $(this).prop('disabled', true);
        await addMember(avatar);
        renderList();
        $search.trigger('focus');
    });

    renderList();

    // The × in its header closes it (no Done button).
    const popup = new Popup($content[0], POPUP_TYPE.TEXT, '', {
        okButton: false,
        cancelButton: false,
        allowVerticalScrolling: true,
        leftAlign: true,
    });
    const shown = showPopup(popup, 'add-member');
    requestAnimationFrame(() => $search.trigger('focus'));
    await shown;
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

function ensurePanel() {
    let $panel = $(`#${PANEL_ID}`);
    if ($panel.length) return $panel;

    $panel = $(`
        <div id="${PANEL_ID}" class="uia-panel gto-panel" role="dialog" aria-label="Group turn order">
            <div class="gto-header" title="Drag to move">
                <span class="gto-title fa-solid fa-list-ol"></span>
                <span class="gto-title-text">Turn order</span>
                <button type="button" class="gto-mode" title="Reply strategy" aria-haspopup="menu" aria-expanded="false"></button>
                <button type="button" class="gto-icon-btn gto-add fa-solid fa-user-plus" title="Add a member"></button>
                <button type="button" class="gto-icon-btn gto-collapse fa-solid fa-chevron-up" title="Collapse"></button>
                <button type="button" class="gto-icon-btn gto-close fa-solid fa-xmark" title="Hide panel (reopen from the Extensions menu)"></button>
            </div>
            <div class="gto-body">
                <ol class="gto-list"></ol>
                <div class="gto-notice"></div>
                <div class="gto-footer">
                    <button type="button" class="menu_button gto-run-all"></button>
                </div>
            </div>
        </div>
    `);
    $('body').append($panel);

    $panel.on('click', '.gto-collapse', () => {
        const s = settings();
        s.collapsed = !s.collapsed;
        saveSettings();
        closeModeMenu();
        render();
        clampGroupPanel();
    });

    $panel.on('click', '.gto-close', () => {
        settings().visible = false;
        saveSettings();
        closeModeMenu();
        onVisibilityChanged();
        render();
    });

    $panel.on('click', '.gto-add', () => {
        closeModeMenu();
        openAddMemberPopup();
    });

    $panel.on('click', '.gto-mode', (event) => {
        event.stopPropagation();
        toggleModeMenu();
    });

    // The strategy menu floats over the page (outside the panel, so the panel doesn't clip it).
    const $menu = $(`<div id="${MENU_ID}" class="gto-mode-menu uia-floating-menu" role="menu" hidden></div>`).appendTo(document.body);
    $menu.on('click', '.gto-mode-option', function () {
        const value = Number($(this).attr('data-value'));
        closeModeMenu();
        setStrategy(value);
        $panel.find('.gto-mode').trigger('focus');
    });
    $menu.on('keydown', onModeMenuKeyDown);

    $panel.on('click', '.gto-toggle', function () {
        toggleMember(String($(this).closest('.gto-member').attr('data-avatar')));
    });

    $panel.on('click', '.gto-speak', function () {
        speakNow(String($(this).closest('.gto-member').attr('data-avatar')));
    });

    $panel.on('click', '.gto-run-all', () => {
        if (roundRun) {
            stopEveryone();
        } else {
            runEveryone();
        }
    });

    $panel.on('click', '.gto-avatar-link', function () {
        // The character pop-up; it has a button for SillyTavern's full editor.
        void openCharacterEditor(String($(this).closest('.gto-member').attr('data-avatar')));
    });

    $panel.on('click', '.gto-remove', function () {
        removeMember(String($(this).closest('.gto-member').attr('data-avatar')));
    });

    $panel.on('pointerdown', '.gto-handle', onHandlePointerDown);
    $panel.on('keydown', '.gto-handle', onHandleKeyDown);

    makeMovable($panel[0], KEY, closeModeMenu);
    $(window).on('resize', closeModeMenu);

    // Close the strategy menu on outside click or Escape.
    $(document).on('pointerdown', (event) => {
        if (!$(event.target).closest(`#${MENU_ID}, #${PANEL_ID} .gto-mode`).length) {
            closeModeMenu();
        }
    });
    $(document).on('keydown', (event) => {
        if (event.key === 'Escape' && isModeMenuOpen()) {
            closeModeMenu();
            $panel.find('.gto-mode').trigger('focus');
        }
    });

    return $panel;
}

// --- Strategy menu ---------------------------------------------------------

function isModeMenuOpen() {
    const menu = document.getElementById(MENU_ID);
    return Boolean(menu && !menu.hidden);
}

function toggleModeMenu() {
    if (isModeMenuOpen()) {
        closeModeMenu();
    } else {
        openModeMenu();
    }
}

function openModeMenu() {
    const group = getCurrentGroup();
    if (!group) return;
    const $panel = $(`#${PANEL_ID}`);
    const $menu = $(`#${MENU_ID}`).empty();
    const current = getStrategy(group);

    for (const option of STRATEGY_MENU) {
        const selected = option.value === current;
        const $option = $('<button type="button" class="gto-mode-option" role="menuitemradio"></button>')
            .attr('data-value', option.value)
            .attr('aria-checked', String(selected))
            .toggleClass('gto-selected', selected);
        $('<span class="gto-mode-check fa-solid"></span>').toggleClass('fa-check', selected).appendTo($option);
        const $text = $('<span class="gto-mode-text"></span>').appendTo($option);
        $('<span class="gto-mode-name"></span>').text(STRATEGY_NAMES[option.value]).appendTo($text);
        $('<span class="gto-mode-desc"></span>').text(option.description).appendTo($text);
        $menu.append($option);
    }

    placeFloatingMenu($menu[0], $panel.find('.gto-mode')[0], $panel[0]);
    $panel.find('.gto-mode').attr('aria-expanded', 'true');

    $menu.find('.gto-selected').trigger('focus');
}

function closeModeMenu() {
    const $panel = $(`#${PANEL_ID}`);
    $(`#${MENU_ID}`).prop('hidden', true);
    $panel.find('.gto-mode').attr('aria-expanded', 'false');
}

function onModeMenuKeyDown(event) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const options = $(`#${MENU_ID} .gto-mode-option`).toArray();
    const index = options.indexOf(document.activeElement);
    const next = event.key === 'ArrowDown'
        ? options[(index + 1) % options.length]
        : options[(index - 1 + options.length) % options.length];
    next?.focus();
}

// --- Rendering -------------------------------------------------------------

function render() {
    const $panel = ensurePanel();
    const group = getCurrentGroup();
    const s = settings();

    if (!group || !s.visible) {
        closeModeMenu();
        $panel.hide();
        return;
    }

    $panel.show();
    applyChrome($panel, KEY);
    applyPosition($panel[0], KEY, defaultPosition);

    // Don't rebuild the list under the user's finger mid-drag.
    if (reorderInProgress) return;

    const strategy = getStrategy(group);
    const strategyName = STRATEGY_NAMES[strategy] ?? '?';
    $panel.find('.gto-mode')
        .empty()
        .append($('<span></span>').text(strategyName))
        .append('<span class="gto-mode-caret fa-solid fa-caret-down"></span>')
        .attr('title', `Reply strategy: ${strategyName} (click to change)`)
        .toggleClass('gto-mode-ok', strategy === STRATEGY.LIST);

    const c = ctx();
    const $list = $panel.find('.gto-list').empty();
    let position = 0;

    for (const avatar of group.members) {
        const chid = findCharacterIndex(avatar);
        const character = chid === -1 ? null : c.characters[chid];
        const enabled = !group.disabled_members.includes(avatar);
        const name = character?.name ?? avatar;
        const thumb = character ? c.getThumbnailUrl('avatar', avatar) : DEFAULT_AVATAR;

        const $item = $('<li class="gto-member"></li>')
            .attr('data-avatar', avatar)
            .toggleClass('gto-disabled', !enabled)
            .toggleClass('gto-missing', !character)
            .toggleClass('gto-speaking', avatar === speakingAvatar);

        $('<span class="gto-handle fa-solid fa-grip-vertical" tabindex="0" role="button"></span>')
            .attr('title', 'Drag to reorder (or focus and use arrow keys)')
            .attr('aria-label', `Reorder ${name}`)
            .appendTo($item);
        $('<span class="gto-pos"></span>').text(enabled ? String(++position) : '–').appendTo($item);
        $('<img class="gto-avatar" alt="" draggable="false">').attr('src', thumb)
            .toggleClass('gto-avatar-link', Boolean(character))
            .attr('title', character ? `Open ${name} in the character editor` : null)
            .appendTo($item);
        $('<span class="gto-name"></span>').text(name).attr('title', name).appendTo($item);
        // Buttons other extensions add to every character (the framework's character actions), e.g. the Toolbox's Tool Response.
        if (character) {
            for (const button of fw().entry.characterActionButtons?.(avatar, { className: 'gto-icon-btn gto-char-action' }) ?? []) $item.append(button);
        }
        $('<button type="button" class="gto-icon-btn gto-speak fa-solid fa-comment"></button>')
            .attr('title', `Make ${name} reply now`)
            .prop('disabled', !character)
            .appendTo($item);
        $('<button type="button" class="gto-icon-btn gto-toggle fa-solid"></button>')
            .addClass(enabled ? 'fa-toggle-on' : 'fa-toggle-off')
            .attr('title', enabled ? `${name} will reply — click to skip` : `${name} is skipped — click to include`)
            .attr('aria-pressed', String(enabled))
            .appendTo($item);
        $('<button type="button" class="gto-icon-btn gto-remove fa-solid fa-xmark"></button>')
            .attr('title', `Remove ${name} from the group`)
            .attr('aria-label', `Remove ${name} from the group`)
            .appendTo($item);

        $list.append($item);
    }

    const notices = [];
    if (!group.members.length) {
        notices.push('This group has no members. Use the add button above.');
    } else if (position === 0) {
        notices.push('Everyone is off: no one will reply after your message.');
    }
    if (group.members.length) {
        if (strategy === STRATEGY.MANUAL) {
            notices.push('In Manual mode no one replies automatically.');
        } else if (strategy !== STRATEGY.LIST) {
            notices.push(`In ${strategyName} mode the order above is ignored.`);
        }
    }
    renderRunButton($panel, position);

    const $notice = $panel.find('.gto-notice').empty().toggle(notices.length > 0);
    for (const text of notices) {
        $('<div></div>').text(text).appendTo($notice);
    }

    if (isModeMenuOpen()) {
        openModeMenu();
    }
}

function renderRunButton($panel, enabledCount) {
    const $button = $panel.find('.gto-run-all').empty();
    if (roundRun) {
        const step = Math.min(roundRun.index + 1, roundRun.avatars.length);
        $button
            .addClass('gto-running')
            .prop('disabled', false)
            .attr('title', 'Stop the current reply and the rest of the round')
            .append('<span class="fa-solid fa-stop"></span>')
            .append($('<span></span>').text(` Stop (${step}/${roundRun.avatars.length})`));
        return;
    }
    $button
        .removeClass('gto-running')
        .prop('disabled', enabledCount === 0)
        .attr('title', 'Every switched-on member replies once, in this order, whatever the strategy. Text in the message box is sent first.')
        .append('<span class="fa-solid fa-forward"></span>')
        .append($('<span></span>').text(' Everyone reply'));
}

function renumber(list) {
    let position = 0;
    for (const item of list.querySelectorAll('.gto-member')) {
        const pos = item.querySelector('.gto-pos');
        if (pos) pos.textContent = item.classList.contains('gto-disabled') ? '–' : String(++position);
    }
}

function currentListOrder(list) {
    return [...list.querySelectorAll('.gto-member')].map(item => item.getAttribute('data-avatar'));
}

// --- Reordering with pointer (mouse, touch, pen) ---------------------------

function onHandlePointerDown(event) {
    const native = event.originalEvent ?? event;
    if (native.button !== undefined && native.button !== 0) return;

    const handle = event.currentTarget;
    const item = handle.closest('.gto-member');
    const list = item?.parentElement;
    if (!item || !list) return;

    native.preventDefault();
    closeModeMenu();
    reorderInProgress = true;
    item.classList.add('gto-dragging');
    const pointerId = native.pointerId;

    // Listen on window, not the handle: moving the row in the DOM drops any
    // pointer capture on it, and we'd never see pointerup.
    const onMove = (ev) => {
        if (ev.pointerId !== pointerId) return;
        ev.preventDefault();
        const y = ev.clientY;
        let before = null;
        for (const sibling of list.querySelectorAll('.gto-member:not(.gto-dragging)')) {
            const rect = sibling.getBoundingClientRect();
            if (y < rect.top + rect.height / 2) {
                before = sibling;
                break;
            }
        }
        if (before) {
            if (item.nextElementSibling !== before) list.insertBefore(item, before);
        } else if (list.lastElementChild !== item) {
            list.appendChild(item);
        }
        renumber(list);
    };

    const onEnd = (ev) => {
        if (ev.pointerId !== pointerId) return;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onEnd);
        window.removeEventListener('pointercancel', onEnd);
        item.classList.remove('gto-dragging');
        reorderInProgress = false;
        applyOrder(currentListOrder(list));
    };

    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
}

function onHandleKeyDown(event) {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const item = event.currentTarget.closest('.gto-member');
    const list = item?.parentElement;
    if (!item || !list) return;

    if (event.key === 'ArrowUp' && item.previousElementSibling) {
        list.insertBefore(item, item.previousElementSibling);
    } else if (event.key === 'ArrowDown' && item.nextElementSibling) {
        list.insertBefore(item.nextElementSibling, item);
    } else {
        return;
    }
    const avatar = item.getAttribute('data-avatar');
    applyOrder(currentListOrder(list)).then(() => {
        // Keep keyboard focus on the moved member after re-render.
        requestAnimationFrame(() => {
            $(`#${PANEL_ID} .gto-member`).filter((_, el) => el.getAttribute('data-avatar') === avatar)
                .find('.gto-handle').trigger('focus');
        });
    });
}

// --- Position --------------------------------------------------------------

function defaultPosition(panel) {
    const width = panel.offsetWidth || 280;
    return { left: window.innerWidth - width - 16, top: 64 };
}

function clampGroupPanel() {
    clampPanel(document.getElementById(PANEL_ID));
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

export function initGroupPanel() {
    ensurePanel();
    const { eventSource, eventTypes } = ctx();
    const on = (name, handler) => {
        if (eventTypes[name]) eventSource.on(eventTypes[name], handler);
    };

    on('CHAT_CHANGED', () => {
        speakingAvatar = null;
        closeModeMenu();
        queueRender();
    });
    on('GROUP_UPDATED', queueRender);
    on('CHARACTER_EDITED', queueRender);
    on('CHARACTER_RENAMED', queueRender);
    on('CHARACTER_DELETED', queueRender);
    on('GROUP_MEMBER_DRAFTED', (chid) => {
        speakingAvatar = ctx().characters[Number(chid)]?.avatar ?? null;
        queueRender();
    });
    const clearSpeaking = () => {
        if (speakingAvatar === null) return;
        speakingAvatar = null;
        queueRender();
    };
    on('GROUP_WRAPPER_FINISHED', clearSpeaking);
    // A character action's state changed (e.g. a Tool Response switched on): redraw the buttons.
    document.addEventListener('stframework:character-actions', queueRender);
    on('GENERATION_STOPPED', () => {
        // The user pressed SillyTavern's own stop button: end the round too.
        if (roundRun) roundRun.cancelled = true;
        clearSpeaking();
    });

    // Native strategy dropdown changes don't emit GROUP_UPDATED.
    $(document).on('change', '#rm_group_activation_strategy', () => setTimeout(queueRender, 0));
    // Native member actions (add/remove/enable/disable/up/down).
    $(document).on('click', '#rm_group_members .right_menu_button, #rm_group_add_members .right_menu_button',
        () => setTimeout(queueRender, 0));

    render();
}

/** Called by index.js when settings change (show/size/position). */
export function renderGroupPanel() {
    render();
    clampGroupPanel();
}

let onVisibilityChanged = () => { };
/** index.js passes a callback to keep the settings drawer in sync. */
export function setGroupVisibilityListener(fn) {
    onVisibilityChanged = fn;
}

