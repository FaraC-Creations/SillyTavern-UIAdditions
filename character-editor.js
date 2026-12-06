/**
 * Character pop-up editor — view and edit a character's card without opening
 * their chat.
 *
 * SillyTavern's own editor only works on the selected character, and selecting
 * loads their chat. This window reads the card directly and saves only the
 * fields you change through /api/characters/merge-attributes (the route
 * SillyTavern's bulk editor uses), then refreshes SillyTavern's copy.
 *
 * 3.1: characters in the open chat (the solo chat's character, a group's members)
 * open here too. SillyTavern's own editor form may hold the same card and saves the
 * whole form on every edit, so after each save here that form is refilled from the
 * saved card (refreshSillyTavernForm), and when SillyTavern saves the card this window
 * reloads it (CHARACTER_EDITED). For them, "Latest chat" becomes "Full editor"
 * (SillyTavern's own editor, staying in the chat).
 */

import * as Script from '../../../../script.js';
import * as WorldInfo from '../../../world-info.js';
import * as Extensions from '../../../extensions.js';
import { ctx, h, icon, toast, makeRoot, showPopup } from './shared.js';
import { EXT, fw } from './fw.js';


/** The open editor, if any: { avatar, popup, reload, markInChat } */
let open = null;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function indexOf(avatar) {
    return ctx().characters.findIndex((ch) => ch?.avatar === avatar);
}

/** Avatars of the characters in the open chat (the solo character, or a group's members). */
function avatarsInChat() {
    const c = ctx();
    if (c.groupId !== undefined && c.groupId !== null && c.groupId !== '') {
        const group = c.groups?.find((g) => String(g.id) === String(c.groupId));
        return new Set(group?.members ?? []);
    }
    const ch = c.characterId !== undefined && c.characterId !== null ? c.characters[Number(c.characterId)] : null;
    return new Set(ch?.avatar ? [ch.avatar] : []);
}

export function isInChat(avatar) {
    return avatarsInChat().has(avatar);
}

/**
 * Open SillyTavern's full editor for a character in the open chat, without
 * changing chats. For a group member this is SillyTavern's own "view character".
 */
export async function openFullEditor(avatar) {
    const c = ctx();
    const chid = indexOf(avatar);
    if (chid === -1) return;
    if (c.groupId !== undefined && c.groupId !== null && c.groupId !== '') {
        // SillyTavern handles clicks on any `.group_member [data-action]` element (delegated on document).
        const member = h('div', { class: 'group_member', 'data-chid': String(chid), 'data-id': avatar, style: 'display:none' },
            h('div', { class: 'right_menu_button', 'data-action': 'view' }));
        document.body.append(member);
        try {
            $(member.firstElementChild).trigger('click');
        } finally {
            setTimeout(() => member.remove(), 0);
        }
        return;
    }
    await c.selectCharacterById(chid);
}

/**
 * The character's card fields exactly as the editor's controls will show them,
 * so an untouched form compares equal to the card:
 * - text boxes turn Windows line endings (\r\n) into \n
 * - the talkativeness slider snaps to 5% steps within 0–100%
 * - depth is a whole number of 0 or more; an unknown role shows as System
 */
function readCard(ch) {
    const data = ch.data ?? {};
    const ext = data.extensions ?? {};
    const depth = ext.depth_prompt ?? {};
    const text = (value) => String(value ?? '').replace(/\r\n?/g, '\n');
    const talkRaw = Number(ext.talkativeness ?? ch.talkativeness);
    const talk = Number.isFinite(talkRaw) ? Math.min(1, Math.max(0, talkRaw)) : 0.5;
    const depthNumber = Number(depth.depth);
    const role = String(depth.role ?? 'system');
    return {
        description: text(data.description ?? ch.description),
        personality: text(data.personality ?? ch.personality),
        scenario: text(data.scenario ?? ch.scenario),
        first_mes: text(data.first_mes ?? ch.first_mes),
        alternate_greetings: Array.isArray(data.alternate_greetings) ? data.alternate_greetings.map(text) : [],
        mes_example: text(data.mes_example ?? ch.mes_example),
        system_prompt: text(data.system_prompt),
        post_history_instructions: text(data.post_history_instructions),
        creator_notes: text(data.creator_notes ?? ch.creatorcomment),
        creator: text(data.creator).replace(/\n/g, ' '),
        character_version: text(data.character_version).replace(/\n/g, ' '),
        depth_prompt: text(depth.prompt),
        depth_depth: Number.isFinite(depthNumber) ? Math.max(0, Math.round(depthNumber)) : 4,
        depth_role: ['system', 'user', 'assistant'].includes(role) ? role : 'system',
        talkativeness: Number((Math.round(talk * 20) / 20).toFixed(2)),
        world: String(ext.world ?? ''),
        fav: ch.fav === true || ch.fav === 'true' || ext.fav === true || ext.fav === 'true',
    };
}

/** The merge payload for the fields that changed. */
function buildUpdate(avatar, before, after) {
    const changed = (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]);
    const update = { avatar };
    const data = {};
    const ext = {};

    // Fields kept both at the top level (V1) and in data (V2).
    for (const key of ['description', 'personality', 'scenario', 'first_mes', 'mes_example']) {
        if (changed(key)) {
            update[key] = after[key];
            data[key] = after[key];
        }
    }
    if (changed('creator_notes')) {
        update.creatorcomment = after.creator_notes;
        data.creator_notes = after.creator_notes;
    }
    for (const key of ['alternate_greetings', 'system_prompt', 'post_history_instructions', 'creator', 'character_version']) {
        if (changed(key)) data[key] = after[key];
    }
    if (changed('depth_prompt') || changed('depth_depth') || changed('depth_role')) {
        ext.depth_prompt = { prompt: after.depth_prompt, depth: after.depth_depth, role: after.depth_role };
    }
    if (changed('talkativeness')) {
        update.talkativeness = String(after.talkativeness);
        ext.talkativeness = String(after.talkativeness);
    }
    if (changed('world')) ext.world = after.world;
    if (changed('fav')) {
        update.fav = after.fav;
        ext.fav = after.fav;
    }
    if (Object.keys(ext).length) data.extensions = ext;
    if (Object.keys(data).length) update.data = data;
    return Object.keys(update).length > 1 ? update : null;
}

/**
 * SillyTavern's character editor form saves the whole form on every edit. When it holds this
 * character's card (its avatar field says so), it is refilled from the card just saved, so a
 * later edit there can't write old text back. The menu isn't switched.
 */
export function refreshSillyTavernForm(avatar) {
    const held = document.getElementById('avatar_url_pole')?.value;
    if (!held || held !== avatar) return;
    const chid = indexOf(avatar);
    if (chid === -1 || typeof Script.select_selected_character !== 'function') return;
    try {
        Script.select_selected_character(chid, { switchMenu: false });
    } catch (error) {
        console.warn('[UI Additions] Could not refresh SillyTavern\'s character editor', error);
    }
}

async function saveUpdate(update) {
    const c = ctx();
    const response = await fetch('/api/characters/merge-attributes', {
        method: 'POST',
        headers: c.getRequestHeaders(),
        body: JSON.stringify(update),
    });
    if (!response.ok) {
        let detail = '';
        try { detail = (await response.json())?.message ?? ''; } catch { /* no body */ }
        throw new Error(detail || `Save failed (${response.status}).`);
    }
    await c.getOneCharacter?.(update.avatar);
    refreshSillyTavernForm(update.avatar);
    Script.printCharactersDebounced?.();
}

// --- Tags (SillyTavern's tag map; entity key for a character is its avatar) ---

function characterTags(avatar) {
    const c = ctx();
    const ids = c.tagMap?.[avatar] ?? [];
    return ids.map((id) => c.tags?.find((t) => t.id === id)).filter(Boolean);
}

function setTag(avatar, tagId, on) {
    const c = ctx();
    if (!c.tagMap) return;
    const list = Array.isArray(c.tagMap[avatar]) ? c.tagMap[avatar] : (c.tagMap[avatar] = []);
    const at = list.indexOf(tagId);
    if (on && at === -1) list.push(tagId);
    if (!on && at !== -1) list.splice(at, 1);
    c.saveSettingsDebounced();
    Script.printCharactersDebounced?.();
}

// --- Images ---

function fullImageUrl(avatar) {
    return `/characters/${encodeURIComponent(avatar)}`;
}

/** Make cached copies of a character's image reload everywhere on the page. */
async function refreshImages(avatar) {
    const urls = [fullImageUrl(avatar), ctx().getThumbnailUrl('avatar', avatar)];
    await Promise.all(urls.map((u) => fetch(u, { cache: 'reload' }).catch(() => null)));
    const stamp = Date.now();
    for (const img of document.querySelectorAll('img')) {
        const src = img.getAttribute('src') || '';
        if (src.startsWith('data:') || (!src.includes(encodeURIComponent(avatar)) && !src.includes(avatar))) continue;
        img.setAttribute('src', `${src.replace(/([?&])t=\d+&?/, '$1').replace(/[?&]$/, '')}${src.includes('?') ? '&' : '?'}t=${stamp}`);
    }
}

async function replaceImage(avatar) {
    const input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif' });
    const file = await new Promise((resolve) => {
        input.addEventListener('change', () => resolve(input.files?.[0] ?? null), { once: true });
        input.click();
    });
    if (!file) return false;
    const c = ctx();
    const form = new FormData();
    form.append('avatar', file);
    form.append('avatar_url', avatar);
    const response = await fetch('/api/characters/edit-avatar', {
        method: 'POST',
        headers: c.getRequestHeaders({ omitContentType: true }),
        body: form,
        cache: 'no-cache',
    });
    if (!response.ok) throw new Error(`Image upload failed (${response.status}).`);
    await refreshImages(avatar);
    await c.getOneCharacter?.(avatar);
    refreshSillyTavernForm(avatar);
    return true;
}

// --- Other extensions ---

let ugModule = undefined;

/** UniversalGenerator's character generator module, wherever it's installed, or null. */
async function loadUniversalGenerator() {
    if (ugModule !== undefined) return ugModule;
    ugModule = null;
    const folders = [...document.querySelectorAll('script[src*="/scripts/extensions/third-party/"]')]
        .map((s) => /\/scripts\/extensions\/third-party\/([^/]+)\//.exec(s.getAttribute('src') || '')?.[1])
        .filter(Boolean)
        .map(decodeURIComponent);
    const isUG = (folder) => {
        if (/universal-?generator/i.test(folder)) return true;
        try {
            return /universalgenerator/i.test(Extensions.getExtensionManifest?.(`third-party/${folder}`)?.display_name ?? '');
        } catch {
            return false;
        }
    };
    for (const folder of folders.filter(isUG)) {
        try {
            const mod = await import(`/scripts/extensions/third-party/${encodeURIComponent(folder)}/src/character.js`);
            if (typeof mod.openCharacterGenerator === 'function') {
                ugModule = mod;
                break;
            }
        } catch (error) {
            console.warn('[UI Additions] Could not load UniversalGenerator from', folder, error);
        }
    }
    return ugModule;
}

function rpgKitAvailable() {
    return Boolean(document.getElementById('rpgk_char_button') && document.getElementById('avatar_url_pole'));
}

/**
 * Open RPG Kit's sheet for a character. RPG Kit's own button reads the character from
 * SillyTavern's editor (#avatar_url_pole) at the moment it's clicked, so point that at
 * this character for the click only, then put it straight back.
 */
function openRpgSheet(avatar) {
    const pole = $('#avatar_url_pole');
    const before = pole.val();
    try {
        pole.val(avatar);
        $('#rpgk_char_button').trigger('click');
    } finally {
        pole.val(before);
    }
}

// ---------------------------------------------------------------------------
// The editor window
// ---------------------------------------------------------------------------

const ROLES = [
    { value: 'system', label: 'System' },
    { value: 'user', label: 'User' },
    { value: 'assistant', label: 'Assistant' },
];

function textarea(value, rows, label) {
    const node = h('textarea', { class: 'text_pole uia-ce-text', rows, 'aria-label': label });
    node.value = value;
    return node;
}

function section(title, open, ...children) {
    return h('details', { class: 'uia-ce-section', open: open || undefined },
        h('summary', { text: title }), h('div', { class: 'uia-ce-section-body' }, children));
}

function field(label, control, hint) {
    return h('label', { class: 'uia-field' }, h('span', { text: label }), control, hint ? h('small', { class: 'uia-muted', text: hint }) : null);
}

/**
 * Open the pop-up editor for a character (also one in the open chat; see the top of this file).
 * @param {string} avatar
 */
export async function openCharacterEditor(avatar) {
    const c = ctx();
    if (indexOf(avatar) === -1) {
        toast.warning('That character no longer exists.');
        return;
    }
    if (open) {
        if (open.avatar === avatar) {
            open.popup.dlg?.focus?.();
            return;
        }
        // One editor at a time; the current one asks about unsaved changes first.
        await open.popup.completeCancelled?.();
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (open) return; // they chose to stay
    }

    try { await c.unshallowCharacter?.(indexOf(avatar)); } catch { /* use what is loaded */ }
    const ch = c.characters[indexOf(avatar)];
    let saved = readCard(ch);
    let lockedReason = '';

    // --- controls
    const ctl = {
        description: textarea(saved.description, 8, 'Description'),
        personality: textarea(saved.personality, 3, 'Personality summary'),
        scenario: textarea(saved.scenario, 3, 'Scenario'),
        first_mes: textarea(saved.first_mes, 6, 'First message'),
        mes_example: textarea(saved.mes_example, 6, 'Example messages'),
        system_prompt: textarea(saved.system_prompt, 3, 'Main prompt override'),
        post_history_instructions: textarea(saved.post_history_instructions, 3, 'Post-history instructions'),
        creator_notes: textarea(saved.creator_notes, 3, 'Creator\'s notes'),
        creator: h('input', { type: 'text', class: 'text_pole', 'aria-label': 'Created by' }),
        character_version: h('input', { type: 'text', class: 'text_pole', 'aria-label': 'Character version' }),
        depth_prompt: textarea(saved.depth_prompt, 3, 'Character\'s note'),
        depth_depth: h('input', { type: 'number', class: 'text_pole', min: 0, max: 9999, step: 1, 'aria-label': 'Depth' }),
        depth_role: h('select', { class: 'text_pole', 'aria-label': 'Role' }, ROLES.map((r) => h('option', { value: r.value, text: r.label }))),
        talkativeness: h('input', { type: 'range', min: 0, max: 1, step: 0.05, 'aria-label': 'Talkativeness' }),
        world: h('select', { class: 'text_pole', 'aria-label': 'Character lorebook' }),
    };
    const talkValue = h('span', { class: 'uia-muted' });
    let greetings = [...saved.alternate_greetings];
    let fav = saved.fav;
    const greetingsBox = h('div', { class: 'uia-ce-greetings' });

    const fillWorlds = (current) => {
        const names = (Array.isArray(WorldInfo.world_names) ? [...WorldInfo.world_names] : []).map(String);
        if (current && !names.includes(current)) names.push(current);
        names.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
        ctl.world.replaceChildren(h('option', { value: '', text: '— None —' }), ...names.map((n) => h('option', { value: n, text: n })));
    };

    const drawGreetings = () => {
        greetingsBox.replaceChildren(...greetings.map((text, i) => {
            const area = textarea(text, 4, `Alternate greeting ${i + 1}`);
            area.addEventListener('input', () => { greetings[i] = area.value; updateDirty(); });
            return h('div', { class: 'uia-ce-greeting' },
                h('div', { class: 'uia-ce-greeting-head' },
                    h('strong', { text: `Greeting ${i + 2}` }),
                    h('button', {
                        type: 'button', class: 'menu_button uia-icon-only uia-danger', title: 'Remove this greeting',
                        onclick: () => { greetings.splice(i, 1); drawGreetings(); updateDirty(); },
                    }, icon('fa-trash-can'))),
                area);
        }), h('button', {
            type: 'button', class: 'menu_button menu_button_icon',
            onclick: () => { greetings.push(''); drawGreetings(); updateDirty(); greetingsBox.querySelector('.uia-ce-greeting:last-of-type textarea')?.focus(); },
        }, icon('fa-plus'), h('span', { text: 'Add alternate greeting' })));
    };

    const fill = (card) => {
        for (const key of ['description', 'personality', 'scenario', 'first_mes', 'mes_example', 'system_prompt', 'post_history_instructions', 'creator_notes', 'creator', 'character_version', 'depth_prompt']) {
            ctl[key].value = card[key];
        }
        ctl.depth_depth.value = String(card.depth_depth);
        ctl.depth_role.value = ROLES.some((r) => r.value === card.depth_role) ? card.depth_role : 'system';
        ctl.talkativeness.value = String(card.talkativeness);
        talkValue.textContent = `${Math.round(card.talkativeness * 100)}%`;
        fillWorlds(card.world);
        ctl.world.value = card.world;
        greetings = [...card.alternate_greetings];
        fav = card.fav;
        drawGreetings();
    };

    const collect = () => ({
        description: ctl.description.value,
        personality: ctl.personality.value,
        scenario: ctl.scenario.value,
        first_mes: ctl.first_mes.value,
        alternate_greetings: [...greetings],
        mes_example: ctl.mes_example.value,
        system_prompt: ctl.system_prompt.value,
        post_history_instructions: ctl.post_history_instructions.value,
        creator_notes: ctl.creator_notes.value,
        creator: ctl.creator.value,
        character_version: ctl.character_version.value,
        depth_prompt: ctl.depth_prompt.value,
        depth_depth: Math.max(0, Math.round(Number(ctl.depth_depth.value) || 0)),
        depth_role: ctl.depth_role.value,
        talkativeness: Number(ctl.talkativeness.value),
        world: ctl.world.value,
        fav,
    });
    const isDirty = () => JSON.stringify(collect()) !== JSON.stringify(saved);

    // --- header
    const image = h('img', { class: 'uia-ce-avatar', src: c.getThumbnailUrl('avatar', avatar), alt: '' });
    const imageButton = h('button', { type: 'button', class: 'uia-ce-avatar-btn', title: 'Change image', 'aria-label': 'Change image' },
        image, h('span', { class: 'uia-ce-avatar-hint' }, icon('fa-camera')));
    const favButton = h('button', { type: 'button', class: 'uia-ce-fav', 'aria-pressed': 'false' }, icon('fa-star'));
    const drawFav = () => {
        favButton.classList.toggle('uia-on', fav);
        favButton.setAttribute('aria-pressed', String(fav));
        favButton.title = fav ? 'Favourite (click to remove)' : 'Mark as favourite';
    };
    favButton.addEventListener('click', () => { fav = !fav; drawFav(); updateDirty(); });

    const tagsBox = h('div', { class: 'uia-ce-tags' });
    const drawTags = () => {
        const current = characterTags(avatar);
        const others = (c.tags ?? []).filter((t) => !current.some((x) => x.id === t.id))
            .sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' }));
        const add = h('select', { class: 'text_pole uia-ce-tag-add', 'aria-label': 'Add a tag' },
            h('option', { value: '', text: '+ tag' }), others.map((t) => h('option', { value: t.id, text: t.name })));
        add.addEventListener('change', () => {
            if (add.value) setTag(avatar, add.value, true);
            drawTags();
        });
        tagsBox.replaceChildren(...current.map((t) => {
            const chip = h('span', { class: 'uia-ce-tag', title: t.name }, h('span', { text: t.name }),
                h('button', {
                    type: 'button', class: 'uia-ce-tag-x', 'aria-label': `Remove tag ${t.name}`, title: 'Remove tag',
                    onclick: () => { setTag(avatar, t.id, false); drawTags(); },
                }, icon('fa-xmark')));
            if (t.color) chip.style.backgroundColor = t.color;
            if (t.color2) chip.style.color = t.color2;
            return chip;
        }), others.length ? add : null);
    };

    const status = h('div', { class: 'uia-status', role: 'status', 'aria-live': 'polite' });
    const lockBanner = h('div', { class: 'uia-warning uia-ce-lock', hidden: true });
    const setStatus = (text, type = 'info') => {
        status.dataset.type = type;
        status.textContent = text;
    };

    const saveButton = h('button', { type: 'button', class: 'menu_button menu_button_icon uia-primary' }, icon('fa-floppy-disk'), h('span', { text: 'Save' }));
    const revertButton = h('button', { type: 'button', class: 'menu_button menu_button_icon', title: 'Undo unsaved changes' }, icon('fa-rotate-left'), h('span', { text: 'Revert' }));
    const updateDirty = () => {
        const dirty = isDirty();
        saveButton.disabled = !dirty || Boolean(lockedReason);
        revertButton.disabled = !dirty;
        saveButton.classList.toggle('uia-dirty', dirty);
        if (dirty && status.dataset.type === 'ok') setStatus('');
    };

    const save = async () => {
        if (lockedReason) return false;
        const after = collect();
        const update = buildUpdate(avatar, saved, after);
        if (!update) { updateDirty(); return true; }
        saveButton.disabled = true;
        setStatus('Saving…', 'busy');
        try {
            await saveUpdate(update);
            saved = after;
            setStatus('Saved.', 'ok');
            updateDirty();
            return true;
        } catch (error) {
            console.error('[UI Additions] Could not save character', error);
            setStatus(`Could not save: ${error?.message || error}`, 'error');
            updateDirty();
            return false;
        }
    };

    /** Ask about unsaved changes. Returns false if the user wants to stay. */
    const settleChanges = async (action) => {
        if (!isDirty()) return true;
        // Closing this question with its × means Stay.
        const answer = await fw().dialogs.form(EXT, 'Save changes first?', h('p', { text: `${ch.name} has unsaved changes. Save them before ${action}?` }), [
            { id: 'save', label: 'Save', icon: 'fa-floppy-disk', kind: 'primary' },
            { id: 'discard', label: 'Don\'t save', icon: 'fa-trash-can' },
            { id: 'stay', label: 'Stay', icon: 'fa-arrow-left' },
        ], { wide: false, kind: 'save-changes', player: false });
        if (answer === 'save') return save();
        return answer === 'discard';
    };

    /** Reload from SillyTavern's copy (after an outside change, e.g. UniversalGenerator). */
    const reload = (force = false) => {
        const fresh = c.characters[indexOf(avatar)];
        if (!fresh) return;
        const card = readCard(fresh);
        if (JSON.stringify(card) === JSON.stringify(saved)) return;
        if (isDirty() && !force) {
            setStatus('This character was changed elsewhere. Revert to load the new version (your unsaved edits would be lost), or Save to keep yours.', 'warn');
            saved = card;
            updateDirty();
            return;
        }
        fill(card);
        saved = collect();
        image.src = `${c.getThumbnailUrl('avatar', avatar)}${c.getThumbnailUrl('avatar', avatar).includes('?') ? '&' : '?'}t=${Date.now()}`;
        drawTags();
        drawFav();
        updateDirty();
        setStatus('Loaded the latest version of the card.', 'ok');
    };

    saveButton.addEventListener('click', save);
    revertButton.addEventListener('click', () => { fill(saved); drawFav(); updateDirty(); setStatus(''); });
    imageButton.addEventListener('click', async () => {
        try {
            if (await replaceImage(avatar)) {
                image.src = `${c.getThumbnailUrl('avatar', avatar)}${c.getThumbnailUrl('avatar', avatar).includes('?') ? '&' : '?'}t=${Date.now()}`;
                setStatus('Image changed.', 'ok');
            }
        } catch (error) {
            console.error('[UI Additions] Image change failed', error);
            setStatus(String(error?.message || error), 'error');
        }
    });

    // --- extension buttons
    const ug = await loadUniversalGenerator();
    const actions = h('div', { class: 'uia-button-row uia-ce-actions' }, saveButton, revertButton);
    if (ug) {
        actions.append(h('button', {
            type: 'button', class: 'menu_button menu_button_icon', title: 'Generate sections for this character (UniversalGenerator)',
            onclick: async () => {
                if (!await settleChanges('generating sections')) return;
                try {
                    await ug.openCharacterGenerator({ extendAvatar: avatar });
                } catch (error) {
                    console.error('[UI Additions] UniversalGenerator failed', error);
                    toast.error('Could not open UniversalGenerator.');
                }
            },
        }, icon('fa-wand-magic-sparkles'), h('span', { text: 'Generate sections' })));
    }
    if (rpgKitAvailable()) {
        actions.append(h('button', {
            type: 'button', class: 'menu_button menu_button_icon', title: 'RPG Kit: open this character\'s RPG sheet (or start one)',
            onclick: () => openRpgSheet(avatar),
        }, icon('fa-dice-d20'), h('span', { text: 'RPG Kit' })));
    }
    // In the open chat: SillyTavern's full editor, staying in the chat (Latest chat would leave a group).
    const latestBtn = h('button', { type: 'button', class: 'menu_button menu_button_icon' });
    const drawLatest = () => {
        const inChat = isInChat(avatar);
        latestBtn.title = inChat
            ? 'Close this window and open SillyTavern\'s full editor for them (rename, duplicate, export, delete), staying in this chat'
            : 'Close this window and open their most recent chat (with the full editor)';
        latestBtn.replaceChildren(icon(inChat ? 'fa-pen-to-square' : 'fa-comments'), h('span', { text: inChat ? 'Full editor' : 'Latest chat' }));
    };
    latestBtn.addEventListener('click', async () => {
        const inChat = isInChat(avatar);
        if (!await settleChanges(inChat ? 'opening the full editor' : 'going to their chat')) return;
        const chid = indexOf(avatar);
        closeQuietly = true;
        popup.complete(c.POPUP_RESULT?.AFFIRMATIVE ?? 1);
        if (inChat) await openFullEditor(avatar);
        else if (chid !== -1) await c.selectCharacterById(chid);
    });
    drawLatest();
    actions.append(latestBtn);
    // Buttons other extensions add to every character (the framework's character actions), e.g. the Toolbox's Tool Response.
    const charActions = h('span', { class: 'uia-ce-char-actions' });
    const drawCharActions = () => charActions.replaceChildren(...(fw().entry.characterActionButtons?.(avatar, { className: 'menu_button menu_button_icon', label: true }) ?? []));
    drawCharActions();
    actions.append(charActions);
    document.addEventListener('stframework:character-actions', drawCharActions);

    // --- layout
    // The name and favourite star are the window's top bar (it moves the window; × closes it).
    const content = makeRoot('uia-dialog uia-ce');
    content.append(
        fw().dialogs.dialogHeader(ch.name, favButton),
        h('div', { class: 'uia-ce-head' },
            imageButton,
            h('div', { class: 'uia-ce-head-text' },
                h('div', { class: 'uia-muted uia-ce-file', text: avatar, title: 'Rename, duplicate, export or delete from SillyTavern\'s full editor (Latest chat).' }),
                tagsBox)),
        lockBanner,
        actions,
        status,
        section('Description', true, ctl.description),
        section('First message', true, ctl.first_mes, h('div', { class: 'uia-ce-sub', text: 'Alternate greetings' }), greetingsBox),
        section('Personality and scenario', false,
            field('Personality summary', ctl.personality),
            field('Scenario', ctl.scenario)),
        section('Example messages', false, ctl.mes_example),
        section('Character\'s note', false,
            ctl.depth_prompt,
            h('div', { class: 'uia-field-row' }, field('Depth', ctl.depth_depth), field('Role', ctl.depth_role)),
            h('small', { class: 'uia-muted', text: 'Inserted into the prompt at this depth while this character is in the chat.' })),
        section('Prompt overrides', false,
            field('Main prompt', ctl.system_prompt, 'Replaces the main prompt for this character. {{original}} keeps the default.'),
            field('Post-history instructions', ctl.post_history_instructions, '{{original}} keeps the default.')),
        section('Lorebook and group settings', false,
            field('Character lorebook', ctl.world),
            h('label', { class: 'uia-field' }, h('span', {}, 'Talkativeness ', talkValue), ctl.talkativeness,
                h('small', { class: 'uia-muted', text: 'How often they chime in, in Natural group mode.' }))),
        section('Creator\'s notes and metadata', false,
            field('Creator\'s notes', ctl.creator_notes),
            h('div', { class: 'uia-field-row' }, field('Created by', ctl.creator), field('Character version', ctl.character_version))));

    ctl.talkativeness.addEventListener('input', () => { talkValue.textContent = `${Math.round(Number(ctl.talkativeness.value) * 100)}%`; });
    content.addEventListener('input', (e) => { if (!e.target.closest('.uia-ce-tags')) updateDirty(); });
    content.addEventListener('change', (e) => { if (!e.target.closest('.uia-ce-tags')) updateDirty(); });
    content.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            save();
        }
    });

    fill(saved);
    // Baseline = what the form actually holds, so opening and closing never counts as a change.
    saved = collect();
    drawFav();
    drawTags();
    updateDirty();

    let closeQuietly = false;
    const popup = new c.Popup(content, c.POPUP_TYPE.TEXT, '', {
        okButton: false, cancelButton: false, wide: true, allowVerticalScrolling: true, leftAlign: true,
        onClosing: async () => {
            if (closeQuietly) return true;
            return settleChanges('closing');
        },
    });

    const onUgChanged = () => setTimeout(() => reload(false), 300);
    document.addEventListener('ug-finalize-changed', onUgChanged);

    open = {
        avatar,
        popup,
        reload,
        redrawActions: () => drawLatest(),
        lock: (reason) => {
            lockedReason = reason;
            lockBanner.hidden = !reason;
            lockBanner.textContent = reason;
            updateDirty();
        },
    };
    try {
        await showPopup(popup, 'character-editor');
    } finally {
        document.removeEventListener('ug-finalize-changed', onUgChanged);
        document.removeEventListener('stframework:character-actions', drawCharActions);
        open = null;
    }
}

export function initCharacterEditor() {
    const { eventSource, eventTypes } = ctx();
    const on = (name, handler) => {
        if (eventTypes[name]) eventSource.on(eventTypes[name], handler);
    };
    // The open chat changed: "Latest chat" / "Full editor" follows whether they're in it. (Saving
    // stays on: SillyTavern's form is refilled after each save, see refreshSillyTavernForm.)
    on('CHAT_CHANGED', () => open?.redrawActions?.());
    on('CHARACTER_EDITED', () => open?.reload(false));
}
