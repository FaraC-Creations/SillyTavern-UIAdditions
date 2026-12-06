/**
 * Story home page — replaces SillyTavern's welcome page with a grid of story
 * cards. Stories are told apart by their bound lorebook (colour, chip, cover),
 * branches are stacked under the chat they came from, and the chat input and
 * welcome shortcuts are hidden while the page is up.
 *
 * SillyTavern's own welcome panel is only hidden, never removed, so turning
 * this off restores it exactly.
 */

import * as Script from '../../../../script.js';
import * as GroupChats from '../../../group-chats.js';
import * as WorldInfo from '../../../world-info.js';
import { ctx, rootSettings, saveSettings, getScale, h, icon, toast, characterByAvatar } from './shared.js';
import { editCover } from './cover-art.js';
import { EXT, fw } from './fw.js';
import { openCharacterEditor } from './character-editor.js';

const HOME_ID = 'uia_home';
const BODY_CLASS = 'uia-home-on';
const NO_BOOK = '\u0000none';
const MAX_MEMBER_AVATARS = 5;

let lastData = null; // { stacks, emptyCount, loaded } from the last fetch
let loadSeq = 0;
let searchText = '';
/** "View hidden": show only hidden stories. Not saved, so the page always opens on the visible ones. */
let viewHidden = false;
let popover = null;

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function home() {
    return rootSettings().home;
}

/** Story card size in percent (per device). */
export function homeScale() {
    return getScale('home');
}

function maxChats() {
    const value = Number(home().maxChats);
    return Number.isFinite(value) ? Math.min(1000, Math.max(10, Math.round(value))) : 100;
}

// ---------------------------------------------------------------------------
// Keys, pins, covers
// ---------------------------------------------------------------------------

const stripExt = (name) => String(name ?? '').replace(/\.jsonl$/i, '');
const ownerKey = (chat) => (chat.isGroup ? `g:${chat.group}` : `c:${chat.avatar}`);
const chatKey = (chat) => `${ownerKey(chat)}/${chat.name}`;

/** Copy SillyTavern's own pins once, so existing pins carry over. */
function importNativePins() {
    const s = home();
    if (s.pinsImported) return;
    s.pinsImported = true;
    try {
        const raw = ctx().accountStorage?.getItem('pinnedChats');
        const pins = raw ? JSON.parse(raw) : {};
        for (const pin of Object.values(pins ?? {})) {
            if (!pin?.file_name) continue;
            const owner = pin.group ? `g:${pin.group}` : `c:${pin.avatar}`;
            rootSettings().pins[`${owner}/${stripExt(pin.file_name)}`] = true;
        }
    } catch (error) {
        console.warn('[UI Additions] Could not import pinned chats', error);
    }
    saveSettings();
}

/** Keep covers, pins, hidden marks and branch links when a chat is renamed anywhere. */
function onChatRenamed({ avatarId, groupId, oldFileName, newFileName } = {}) {
    const owner = groupId ? `g:${groupId}` : `c:${avatarId}`;
    const oldKey = `${owner}/${stripExt(oldFileName)}`;
    const newKey = `${owner}/${stripExt(newFileName)}`;
    if (!oldFileName || !newFileName || oldKey === newKey) return;
    const root = rootSettings();
    for (const map of [root.covers.chats, root.pins, root.hidden]) {
        if (oldKey in map) {
            map[newKey] = map[oldKey];
            delete map[oldKey];
        }
    }
    // Branches still point at the old name; remember where it went.
    root.renames[oldKey] = stripExt(newFileName);
    saveSettings();
}

function onChatDeleted() {
    if (isHomeShowing()) refresh();
}

// ---------------------------------------------------------------------------
// Names and dates
// ---------------------------------------------------------------------------

const STAMP = /\d{4}-\d{1,2}-\d{1,2}\s*@\s*\d{1,2}h\s*\d{1,2}m\s*\d{1,2}s(?:\s*\d+\s*ms)?/i;

/** Turn a chat file name into a readable title. */
function describeName(name) {
    let base = String(name);
    let branch = null;
    const branchSuffix = / - Branch #(\d+)$/.exec(base);
    if (branchSuffix) {
        branch = Number(branchSuffix[1]);
        base = base.slice(0, branchSuffix.index);
    }
    const branchPrefix = /^Branch #(\d+) - /.exec(base);
    if (branchPrefix) {
        branch = branch ?? Number(branchPrefix[1]);
        base = base.slice(branchPrefix[0].length);
    }
    base = base.replace(/^Checkpoint #\d+ - /, '');

    const stamp = STAMP.exec(base);
    // "Name - 2026-11-25@20h10m13s000ms" or just the stamp: no real title.
    // Default names are "<character> - <timestamp>": nothing after the stamp.
    const untitled = Boolean(stamp) && !base.slice(stamp.index + stamp[0].length).trim();
    let date = null;
    if (stamp) {
        const m = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(stamp[0]);
        if (m) date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    }
    return { title: untitled ? null : base.trim(), date, branch };
}

function displayTitle(chat) {
    const info = describeName(chat.name);
    let title = info.title;
    if (!title) {
        const date = info.date ?? new Date(chat.last);
        title = `Untitled · ${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' })}`;
    }
    return { title, untitled: !info.title, branch: info.branch };
}

function toMillis(value) {
    try {
        const m = ctx().timestampToMoment?.(value);
        if (m?.isValid?.()) return m.valueOf();
    } catch { /* fall through */ }
    const n = typeof value === 'number' ? value : Date.parse(value);
    return Number.isFinite(n) ? n : 0;
}

function relativeTime(ms) {
    if (!ms) return '';
    if (window.moment) return window.moment(ms).fromNow();
    return new Date(ms).toLocaleDateString();
}

function plainText(text) {
    return String(text ?? '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/[*_~`#>]+/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/** A stable hue for a lorebook or title, so a story type keeps its colour. */
function hueFor(text) {
    let hash = 2166136261;
    for (const ch of String(text)) {
        hash ^= ch.codePointAt(0);
        hash = Math.imul(hash, 16777619);
    }
    return Math.abs(hash) % 360;
}

function initials(text) {
    const words = String(text).replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
    if (!words.length) return '?';
    return (words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[1][0]).toUpperCase();
}

// ---------------------------------------------------------------------------
// Loading chats
// ---------------------------------------------------------------------------

async function fetchChats() {
    const c = ctx();
    const response = await fetch('/api/chats/recent', {
        method: 'POST',
        headers: c.getRequestHeaders(),
        body: JSON.stringify({ max: maxChats(), pinned: [], metadata: true }),
        cache: 'no-cache',
    });
    if (!response.ok) throw new Error(`Could not load recent chats (${response.status}).`);
    const data = await response.json();
    if (!Array.isArray(data)) return [];

    const chats = [];
    for (const raw of data) {
        if (!raw?.file_name) continue;
        const isGroup = Boolean(raw.group);
        const character = isGroup ? null : characterByAvatar(raw.avatar);
        const group = isGroup ? c.groups.find((x) => String(x.id) === String(raw.group)) : null;
        if (!character && !group) continue;
        const meta = raw.chat_metadata && typeof raw.chat_metadata === 'object' ? raw.chat_metadata : {};
        const book = typeof meta[WorldInfo.METADATA_KEY ?? 'world_info'] === 'string' ? meta[WorldInfo.METADATA_KEY ?? 'world_info'] : '';
        chats.push({
            name: stripExt(raw.file_name),
            isGroup,
            avatar: raw.avatar || '',
            group: isGroup ? String(raw.group) : '',
            ownerName: character?.name || group?.name || '',
            character,
            groupData: group,
            items: Number(raw.chat_items) || 0,
            mes: plainText(raw.mes),
            last: toMillis(raw.last_mes),
            book,
            parent: typeof meta.main_chat === 'string' ? stripExt(meta.main_chat) : '',
        });
    }
    return chats;
}

/** Group chats into stories: an original chat plus its branches. */
function buildStacks(chats) {
    const renames = rootSettings().renames;
    const byKey = new Map(chats.map((chat) => [chatKey(chat), chat]));

    const resolveName = (owner, name) => {
        let current = name;
        const seen = new Set();
        while (renames[`${owner}/${current}`] && !seen.has(current)) {
            seen.add(current);
            current = renames[`${owner}/${current}`];
        }
        return current;
    };

    const rootOf = (chat) => {
        let current = chat;
        const seen = new Set([chatKey(chat)]);
        while (current.parent) {
            const parentKey = `${ownerKey(current)}/${resolveName(ownerKey(current), current.parent)}`;
            const parent = byKey.get(parentKey);
            if (!parent || seen.has(parentKey)) break;
            seen.add(parentKey);
            current = parent;
        }
        return current;
    };

    const stacks = new Map();
    for (const chat of chats) {
        const root = rootOf(chat);
        const key = chatKey(root);
        if (!stacks.has(key)) stacks.set(key, { root, members: [] });
        stacks.get(key).members.push(chat);
    }

    const { pins, hidden } = rootSettings();
    const result = [];
    let emptyCount = 0;
    for (const stack of stacks.values()) {
        const visible = stack.members.filter((m) => m.items > 0);
        emptyCount += stack.members.length - visible.length;
        if (!visible.length) continue;
        visible.sort((a, b) => b.last - a.last);
        const head = visible[0];
        result.push({
            key: chatKey(stack.root),
            root: stack.root,
            head,
            members: visible,
            last: head.last,
            book: head.book || stack.root.book || '',
            pinned: stack.members.some((m) => pins[chatKey(m)]),
            hidden: [stack.root, ...stack.members].some((m) => hidden[chatKey(m)]),
        });
    }
    return { stacks: result, emptyCount };
}

// ---------------------------------------------------------------------------
// Cover resolution
// ---------------------------------------------------------------------------

/** The lorebooks of a story's characters (solo: theirs; group: each member's), in order. */
function characterBooks(chat) {
    const people = chat?.isGroup
        ? (chat.groupData?.members ?? []).map((avatar) => characterByAvatar(avatar))
        : [chat?.character ?? characterByAvatar(chat?.avatar)];
    return [...new Set(people.filter(Boolean).map((ch) => String(ch?.data?.extensions?.world ?? '')).filter(Boolean))];
}

/**
 * The lorebook cover a story falls back to: its chat lorebook's cover, else the first of its
 * characters' lorebooks that has one.
 */
function bookCoverFor(stack) {
    const { books } = rootSettings().covers;
    if (stack.book && books[stack.book]) return books[stack.book];
    for (const book of characterBooks(stack.head)) if (books[book]) return books[book];
    return null;
}

/** A lorebook's cover art ('' when none). */
export const lorebookCover = (book) => (book ? rootSettings().covers.books[book] || '' : '');

function coverFor(stack) {
    const { chats } = rootSettings().covers;
    for (const chat of [stack.head, stack.root, ...stack.members]) {
        const url = chats[chatKey(chat)];
        if (url) return url;
    }
    return bookCoverFor(stack);
}

function coverNode(url, label, hueSource) {
    if (url) {
        return h('img', { class: 'uia-cover-img', src: url, alt: '', loading: 'lazy', draggable: false });
    }
    const hue = hueFor(hueSource);
    const tile = h('div', { class: 'uia-cover-tile', 'aria-hidden': 'true' },
        h('span', { class: 'uia-cover-initials', text: initials(label) }),
        icon('fa-book-open uia-cover-glyph'));
    tile.style.setProperty('--uia-hue', String(hue));
    return tile;
}

function bookChip(book) {
    if (!book) return null;
    const chip = h('button', {
        type: 'button', class: 'uia-book-chip', title: `Lorebook: ${book} (click to open)`,
        'aria-label': `Open lorebook ${book}`,
    }, icon('fa-book-atlas'), h('span', { text: book }));
    chip.style.setProperty('--uia-hue', String(hueFor(book)));
    chip.addEventListener('click', (e) => { e.stopPropagation(); openLorebook(book); });
    return chip;
}

/** The characters in a chat: the solo character, or the group's members that still exist. */
function membersOf(chat) {
    if (!chat.isGroup) return chat.character ? [chat.character] : [];
    const avatars = Array.isArray(chat.groupData?.members) ? chat.groupData.members : [];
    return avatars.map((a) => characterByAvatar(a)).filter(Boolean);
}

/** A small avatar (optionally with the name) that opens the character pop-up editor. */
function characterButton(character, { withName = false, className = '' } = {}) {
    const button = h('button', {
        type: 'button', class: `uia-char-link ${className}`, title: `Edit ${character.name}`, 'aria-label': `Edit ${character.name}`,
    }, h('img', { class: 'uia-owner-avatar', src: ctx().getThumbnailUrl('avatar', character.avatar), alt: '', loading: 'lazy' }),
    withName ? h('span', { text: character.name }) : null);
    button.addEventListener('click', (e) => {
        e.stopPropagation();
        void openCharacterEditor(character.avatar);
    });
    return button;
}

/** The "who" line of a card: the character (clickable), or the group's name and members (each clickable). */
function ownerLine(chat) {
    if (!chat.isGroup) {
        if (chat.character) return h('span', { class: 'uia-owner' }, characterButton(chat.character, { withName: true }));
        return h('span', { class: 'uia-owner' }, ownerAvatar(chat), h('span', { text: chat.ownerName }));
    }
    const members = membersOf(chat);
    const shown = members.slice(0, MAX_MEMBER_AVATARS);
    return h('span', { class: 'uia-owner uia-owner-group', title: `${chat.ownerName}: ${members.map((m) => m.name).join(', ')}` },
        icon('fa-users uia-owner-icon'),
        h('span', { class: 'uia-owner-name', text: chat.ownerName }),
        h('span', { class: 'uia-member-row' },
            shown.map((m) => characterButton(m, { className: 'uia-member' })),
            members.length > shown.length ? h('span', { class: 'uia-more-members', text: `+${members.length - shown.length}` }) : null));
}

function ownerAvatar(chat) {
    const c = ctx();
    if (chat.isGroup && chat.groupData && typeof GroupChats.getGroupAvatar === 'function') {
        try {
            const $avatar = GroupChats.getGroupAvatar(chat.groupData);
            const node = $avatar?.[0];
            if (node) {
                node.classList.add('uia-owner-avatar');
                return node;
            }
        } catch { /* fall back */ }
    }
    if (chat.character) {
        return h('img', { class: 'uia-owner-avatar', src: c.getThumbnailUrl('avatar', chat.character.avatar), alt: '', loading: 'lazy' });
    }
    return h('span', { class: 'uia-owner-avatar' }, icon('fa-users'));
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

async function openChat(chat) {
    closePopover();
    const c = ctx();
    try {
        if (chat.isGroup) {
            await GroupChats.openGroupById(chat.group);
            Script.setActiveGroup?.(chat.group);
            c.saveSettingsDebounced();
            if (c.getCurrentChatId() !== chat.name) await GroupChats.openGroupChat(chat.group, chat.name);
        } else {
            const chid = c.characters.findIndex((x) => x.avatar === chat.avatar);
            if (chid === -1) throw new Error('Character not found.');
            await c.selectCharacterById(chid);
            Script.setActiveCharacter?.(chat.avatar);
            c.saveSettingsDebounced();
            if (c.getCurrentChatId() !== chat.name) await c.openCharacterChat(chat.name);
        }
    } catch (error) {
        console.error('[UI Additions] Could not open chat', error);
        toast.error('Could not open that chat. See the browser console for details.');
    }
}

/** Rename a chat file (covers, pins and branches follow via CHAT_RENAMED). */
async function renameChat(chat, newName) {
    const c = ctx();
    const name = String(newName ?? '').trim();
    if (!name || name === chat.name) return;
    try {
        if (chat.isGroup) {
            await Script.renameGroupOrCharacterChat({ groupId: chat.group, oldFileName: chat.name, newFileName: name, loader: false });
        } else {
            const chid = c.characters.findIndex((x) => x.avatar === chat.avatar);
            if (chid === -1) throw new Error('Character not found.');
            await Script.renameGroupOrCharacterChat({ characterId: String(chid), oldFileName: chat.name, newFileName: name, loader: false });
            await Script.updateRemoteChatName?.(chid, name);
        }
    } catch (error) {
        console.error('[UI Additions] Rename failed', error);
        toast.error('Could not rename the chat.');
    }
    refresh();
}

/** Turn a card's title into a text box; Enter or leaving it saves, Escape cancels. */
function startRename(titleEl, chat) {
    if (titleEl.querySelector('input')) return;
    const { untitled } = displayTitle(chat);
    const input = h('input', {
        type: 'text', class: 'text_pole uia-title-input', 'aria-label': 'Story name',
        placeholder: 'Name this story',
    });
    input.value = untitled ? '' : chat.name;
    const original = [...titleEl.childNodes];
    titleEl.replaceChildren(input);
    titleEl.classList.add('uia-editing');
    input.focus();
    input.select();

    let done = false;
    const finish = (save) => {
        if (done) return;
        done = true;
        const value = input.value.trim();
        titleEl.classList.remove('uia-editing');
        titleEl.replaceChildren(...original);
        if (save && value && value !== chat.name) renameChat(chat, value);
    };
    for (const type of ['click', 'pointerdown', 'dblclick']) input.addEventListener(type, (e) => e.stopPropagation());
    input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        else if (e.key === 'Escape') { e.preventDefault(); finish(false); titleEl.focus(); }
    });
    input.addEventListener('blur', () => finish(true));
}

async function deleteChat(chat, stack) {
    closePopover();
    const c = ctx();
    const { title } = displayTitle(chat);
    const others = stack.members.length - 1;
    const note = others > 0
        ? `This deletes only this chat file. The story's ${others} other version${others === 1 ? '' : 's'} stay.`
        : 'This deletes the chat file. It can\'t be undone.';
    if (!await fw().dialogs.confirm(EXT, `Delete "${title}"?`, note, { okButton: 'Delete', danger: true })) return;
    try {
        if (chat.isGroup) {
            await GroupChats.deleteGroupChatByName(chat.group, chat.name);
        } else {
            const chid = c.characters.findIndex((x) => x.avatar === chat.avatar);
            if (chid === -1) throw new Error('Character not found.');
            await Script.deleteCharacterChatByName(String(chid), chat.name);
        }
        const root = rootSettings();
        delete root.covers.chats[chatKey(chat)];
        delete root.pins[chatKey(chat)];
        delete root.hidden[chatKey(chat)];
        saveSettings();
        toast.success('Chat deleted.');
    } catch (error) {
        console.error('[UI Additions] Delete failed', error);
        toast.error('Could not delete the chat.');
    }
    refresh();
}

/** Hide a story from the page (or bring it back). Hidden stories show only with "View hidden" on. */
function toggleHidden(stack) {
    closePopover();
    const hidden = rootSettings().hidden;
    const title = displayTitle(stack.head).title;
    if (stack.hidden) {
        for (const m of [stack.root, ...stack.members]) delete hidden[chatKey(m)];
    } else {
        hidden[chatKey(stack.root)] = true;
    }
    stack.hidden = !stack.hidden;
    saveSettings();
    if (stack.hidden) toast.info(`"${title}" is hidden. Turn on View hidden to see it.`);
    else toast.info(`"${title}" is visible again.`);
    if (lastData) renderBody();
}

function togglePin(stack) {
    closePopover();
    const pins = rootSettings().pins;
    if (stack.pinned) {
        for (const m of stack.members) delete pins[chatKey(m)];
        delete pins[chatKey(stack.root)];
    } else {
        pins[chatKey(stack.root)] = true;
    }
    saveSettings();
    if (lastData) {
        stack.pinned = !stack.pinned;
        render();
    }
}

function openLorebook(book) {
    closePopover();
    if (typeof WorldInfo.openWorldInfoEditor === 'function') WorldInfo.openWorldInfoEditor(book);
}

/** A story's messages for the cover prompt, oldest first, without hidden and system messages. */
async function storyMessages(chat) {
    const c = ctx();
    const body = chat.isGroup
        ? { id: chat.name }
        : { ch_name: chat.ownerName, file_name: chat.name, avatar_url: chat.avatar };
    const response = await fetch(chat.isGroup ? '/api/chats/group/get' : '/api/chats/get', {
        method: 'POST', headers: c.getRequestHeaders(), body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`The server answered ${response.status}.`);
    const data = await response.json();
    return (Array.isArray(data) ? data : [])
        .filter((m) => m && typeof m.mes === 'string' && !m.is_system && m.extra?.type !== 'narrator' && m.mes.trim())
        .map((m) => ({ name: m.name || (m.is_user ? 'User' : 'Narrator'), text: m.mes }));
}

async function editStoryCover(stack) {
    closePopover();
    const covers = rootSettings().covers;
    const key = chatKey(stack.root);
    const current = covers.chats[key] || covers.chats[chatKey(stack.head)] || null;
    const { title } = displayTitle(stack.head);
    const inherited = bookCoverFor(stack);
    const result = await editCover({
        title: `Cover for "${title}"`,
        current,
        inherited,
        clearLabel: inherited ? 'Use lorebook cover' : 'Remove cover',
        storyTitle: title,
        workKey: `story:${key}`,
        context: {
            heading: [`Story title: ${title}`, stack.head.ownerName ? `Main character or group: ${stack.head.ownerName}` : ''],
            books: stack.book ? [stack.book] : characterBooks(stack.head),
            getMessages: () => storyMessages(stack.head),
        },
    });
    if (!result) return;
    for (const m of stack.members) delete covers.chats[chatKey(m)];
    if (result.url) covers.chats[key] = result.url;
    else delete covers.chats[key];
    saveSettings();
    render();
}

/** Sets, generates or removes a lorebook's cover art (also from SillyTavern's World Info editor). */
export async function editBookCover(book) {
    closePopover();
    const covers = rootSettings().covers;
    const result = await editCover({
        title: `Lorebook cover: ${book}`,
        current: covers.books[book] || null,
        inherited: null,
        clearLabel: 'Remove cover',
        storyTitle: book,
        workKey: `book:${book}`,
        context: {
            heading: [`Story world: ${book}`],
            books: [book],
            getMessages: null,
        },
    });
    if (!result) return;
    setBookCover(book, result.url);
}

/** Sets (url) or removes (null / '') a lorebook's cover art. */
export function setBookCover(book, url) {
    if (!book) return;
    const covers = rootSettings().covers;
    if (url) covers.books[book] = url;
    else delete covers.books[book];
    saveSettings();
    render();
}

function startScenario() {
    const command = ctx().SlashCommandParser?.commands?.['ug-scenario'];
    if (typeof command?.callback !== 'function') return;
    try {
        command.callback({}, '');
    } catch (error) {
        console.error('[UI Additions] Start Scenario failed', error);
    }
}

function nativeTemporaryChatButton() {
    return document.querySelector('#chat .welcomePanel .openTemporaryChat');
}

// ---------------------------------------------------------------------------
// Popovers (card menu, branch list)
// ---------------------------------------------------------------------------

function closePopover() {
    if (!popover) return;
    popover.node.remove();
    popover.anchor?.setAttribute('aria-expanded', 'false');
    popover = null;
}

function openPopover(anchor, content) {
    const wasOpen = popover?.anchor === anchor;
    closePopover();
    if (wasOpen) return;
    const node = h('div', { class: 'uia-popover', role: 'menu' }, content);
    node.style.setProperty('--uia-home-scale', String(homeScale() / 100));
    document.body.append(node);
    const rect = anchor.getBoundingClientRect();
    const width = node.offsetWidth;
    const height = node.offsetHeight;
    let left = Math.min(rect.right - width, window.innerWidth - width - 8);
    left = Math.max(8, left);
    let top = rect.bottom + 4;
    if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 4);
    node.style.left = `${left}px`;
    node.style.top = `${top}px`;
    anchor.setAttribute('aria-expanded', 'true');
    popover = { node, anchor, top: rect.top };
    node.querySelector('button')?.focus({ preventScroll: true });
}

function showBranches(anchor, stack) {
    const items = stack.members.map((chat) => {
        const { title } = displayTitle(chat);
        const isRoot = chat === stack.root;
        return h('button', { type: 'button', class: 'uia-branch-item', role: 'menuitem', onclick: () => openChat(chat) },
            h('span', { class: 'uia-branch-title' },
                icon(isRoot ? 'fa-book' : 'fa-code-branch'),
                h('span', { text: title }),
                isRoot ? h('span', { class: 'uia-tag', text: 'original' }) : null),
            h('span', { class: 'uia-branch-meta', text: `${relativeTime(chat.last)} · ${chat.items} message${chat.items === 1 ? '' : 's'}` }),
            chat.mes ? h('span', { class: 'uia-branch-excerpt', text: chat.mes }) : null);
    });
    openPopover(anchor, [h('div', { class: 'uia-popover-title', text: `${stack.members.length} versions` }), ...items]);
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function branchLabel(isBranch, branch, title, rootTitle) {
    const number = branch ? ` ${branch}` : '';
    if (!isBranch) return `branch${number}`;
    return title === rootTitle ? `branch${number}` : `branch${number} of ${rootTitle}`;
}

function cardFor(stack) {
    const chat = stack.head;
    const { title, branch } = displayTitle(chat);
    const isBranch = chat !== stack.root;
    const rootTitle = displayTitle(stack.root).title;
    const cover = coverFor(stack);

    const coverButton = h('button', {
        type: 'button', class: 'uia-card-btn uia-card-cover-btn', title: 'Set cover', 'aria-label': `Set cover for ${title}`,
    }, icon('fa-image'));
    coverButton.addEventListener('click', (e) => { e.stopPropagation(); editStoryCover(stack); });

    const versions = stack.members.length;
    const deleteButton = h('button', {
        type: 'button', class: 'uia-card-btn uia-card-delete',
        title: versions > 1 ? 'Delete this version (the other versions stay)' : 'Delete this story',
        'aria-label': `Delete ${title}`,
    }, icon('fa-trash-can'));
    deleteButton.addEventListener('click', (e) => { e.stopPropagation(); deleteChat(chat, stack); });

    const hideButton = h('button', {
        type: 'button', class: `uia-card-btn uia-card-hide${stack.hidden ? ' uia-on' : ''}`,
        title: stack.hidden ? 'Unhide this story' : 'Hide this story',
        'aria-label': `${stack.hidden ? 'Unhide' : 'Hide'} ${title}`,
    }, icon(stack.hidden ? 'fa-eye' : 'fa-eye-slash'));
    hideButton.addEventListener('click', (e) => { e.stopPropagation(); toggleHidden(stack); });

    const titleEl = h('div', {
        class: 'uia-card-title', tabindex: '0', role: 'button',
        title: `${title} (click to rename)`, 'aria-label': `Rename ${title}`,
    }, h('span', { text: title }), icon('fa-pen uia-title-pen'));
    titleEl.addEventListener('click', (e) => { e.stopPropagation(); startRename(titleEl, chat); });
    titleEl.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target === titleEl) {
            e.preventDefault();
            e.stopPropagation();
            startRename(titleEl, chat);
        }
    });

    const pinButton = h('button', {
        type: 'button', class: `uia-card-btn uia-card-pin${stack.pinned ? ' uia-on' : ''}`,
        title: stack.pinned ? 'Unpin' : 'Pin to the front', 'aria-pressed': String(stack.pinned),
    }, icon('fa-thumbtack'));
    pinButton.addEventListener('click', (e) => { e.stopPropagation(); togglePin(stack); });

    let branchButton = null;
    if (stack.members.length > 1) {
        branchButton = h('button', {
            type: 'button', class: 'uia-branch-badge', title: 'Show all versions of this story', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
        }, icon('fa-code-branch'), h('span', { text: String(stack.members.length) }));
        branchButton.addEventListener('click', (e) => { e.stopPropagation(); showBranches(branchButton, stack); });
    }

    const card = h('article', {
        class: `uia-card${stack.pinned ? ' uia-pinned' : ''}${stack.hidden ? ' uia-hidden-story' : ''}`, tabindex: '0', role: 'button',
        'aria-label': `Open ${title}`, 'data-key': stack.key,
    },
    h('div', { class: 'uia-card-cover' },
        coverNode(cover, stack.book || title, stack.book || title),
        h('div', { class: 'uia-card-corner' }, deleteButton, hideButton),
        h('div', { class: 'uia-card-tools' }, pinButton, coverButton),
        branchButton),
    h('div', { class: 'uia-card-body' },
        titleEl,
        isBranch || branch
            ? h('div', { class: 'uia-card-sub' }, icon('fa-code-branch'), h('span', { text: branchLabel(isBranch, branch, title, rootTitle) }))
            : null,
        h('div', { class: 'uia-card-chips' }, bookChip(stack.book),
            ownerLine(chat)),
        chat.mes ? h('p', { class: 'uia-card-excerpt', text: chat.mes }) : null,
        h('div', { class: 'uia-card-foot' },
            h('span', { title: new Date(chat.last).toLocaleString(), text: relativeTime(chat.last) }),
            h('span', {}, icon('fa-comment'), ` ${chat.items}`))));

    card.addEventListener('click', (e) => {
        if (e.target.closest('input, .uia-editing')) return;
        openChat(chat);
    });
    card.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target === card) {
            e.preventDefault();
            openChat(chat);
        }
    });
    return card;
}

function matchesSearch(stack) {
    if (!searchText) return true;
    const needle = searchText.toLowerCase();
    return stack.members.some((m) => [displayTitle(m).title, m.name, m.ownerName, m.book, m.mes, ...membersOf(m).map((x) => x.name)]
        .some((field) => String(field ?? '').toLowerCase().includes(needle)));
}

function sortStacks(stacks) {
    return [...stacks].sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || (b.last - a.last));
}

function sectionHeader(label, count, book, people = null) {
    const header = h('div', { class: 'uia-section-head' });
    if (people?.length) {
        header.append(h('span', { class: 'uia-section-people' }, people.map((p) => characterButton(p, { className: 'uia-section-person' }))));
    }
    if (book !== undefined) {
        const covers = rootSettings().covers.books;
        const thumb = h('span', { class: 'uia-section-thumb' }, coverNode(covers[book] || null, book, book));
        header.append(thumb);
    }
    header.append(h('h3', { text: label }), h('span', { class: 'uia-count', text: String(count) }));
    if (book) {
        header.append(
            h('button', { type: 'button', class: 'uia-card-btn', title: 'Set a cover for every story using this lorebook', onclick: () => editBookCover(book) }, icon('fa-image')),
            h('button', { type: 'button', class: 'uia-card-btn', title: 'Open this lorebook', onclick: () => openLorebook(book) }, icon('fa-book-atlas')));
    }
    return header;
}

/** The stories this view shows: only hidden ones with "View hidden" on, otherwise only visible ones. */
function inView(stack) {
    return Boolean(stack.hidden) === viewHidden;
}

function renderGrid(container) {
    const sort = home().sort;
    const stacks = sortStacks(lastData.stacks.filter((s) => inView(s) && matchesSearch(s)));

    if (viewHidden && !lastData.stacks.some(inView)) {
        container.append(h('div', { class: 'uia-empty' },
            h('p', { text: 'No hidden stories.' }),
            h('p', { class: 'uia-muted', text: 'Hide a story with the eye button on its card. Turn off View hidden to see your other stories.' })));
        return;
    }
    if (!lastData.stacks.some(inView)) {
        container.append(h('div', { class: 'uia-empty' },
            h('p', { text: 'Every story is hidden.' }),
            h('p', { class: 'uia-muted', text: 'Turn on View hidden to see them.' })));
        return;
    }
    if (!lastData.stacks.length) {
        container.append(h('div', { class: 'uia-empty' },
            h('p', { text: 'No stories yet.' }),
            h('p', { class: 'uia-muted', text: 'Start a chat with a character, or use Start Scenario.' })));
        return;
    }
    if (!stacks.length) {
        container.append(h('div', { class: 'uia-empty' }, h('p', { text: `Nothing matches "${searchText}".` })));
        return;
    }

    if (sort === 'recent') {
        container.append(h('div', { class: 'uia-grid' }, stacks.map(cardFor)));
        return;
    }

    // Sections: key -> { label, people, book, list }
    const groups = new Map();
    const add = (key, make, stack) => {
        if (!groups.has(key)) groups.set(key, { ...make(), list: [] });
        groups.get(key).list.push(stack);
    };
    for (const stack of stacks) {
        if (sort === 'lorebook') {
            const key = stack.book || NO_BOOK;
            add(key, () => ({ label: key === NO_BOOK ? 'No lorebook' : key, book: key === NO_BOOK ? undefined : key }), stack);
        } else if (sort === 'character') {
            // Every character in the story gets it, including each member of a group.
            for (const person of membersOf(stack.head)) {
                add(person.avatar, () => ({ label: person.name, people: [person] }), stack);
            }
        } else if (sort === 'groups') {
            if (!stack.head.isGroup) continue;
            const people = membersOf(stack.head).sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' }));
            const key = people.map((p) => p.avatar).join('|') || `group:${stack.head.group}`;
            add(key, () => ({ label: people.length ? joinNames(people.map((p) => p.name)) : stack.head.ownerName, people }), stack);
        }
    }

    if (!groups.size) {
        container.append(h('div', { class: 'uia-empty' }, h('p', {
            text: sort === 'groups' ? (searchText ? `No group stories match "${searchText}".` : 'No group stories yet.') : 'Nothing to show.',
        })));
        return;
    }

    const newest = (list) => Math.max(...list.map((s) => s.last));
    const ordered = [...groups.entries()].sort(([ka, a], [kb, b]) => {
        if (ka === NO_BOOK) return 1;
        if (kb === NO_BOOK) return -1;
        return newest(b.list) - newest(a.list);
    });
    for (const [, group] of ordered) {
        container.append(h('section', { class: 'uia-section' },
            sectionHeader(group.label, group.list.length, group.book, group.people),
            h('div', { class: 'uia-grid' }, group.list.map(cardFor))));
    }
}

function joinNames(names) {
    if (names.length <= 1) return names.join('');
    return `${names.slice(0, -1).join(', ')} & ${names.at(-1)}`;
}

function header() {
    const s = home();
    const search = h('input', {
        type: 'search', class: 'text_pole uia-search', placeholder: 'Search stories, lorebooks, characters…', 'aria-label': 'Search stories',
    });
    search.value = searchText;
    let timer = null;
    search.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
            searchText = search.value.trim();
            renderBody();
        }, 120);
    });

    const sortButtons = [
        ['recent', 'Recent', 'fa-clock'],
        ['lorebook', 'Lorebook', 'fa-book-atlas'],
        ['character', 'Character', 'fa-user'],
        ['groups', 'Groups', 'fa-users'],
    ].map(([value, label, iconName]) => h('button', {
        type: 'button', class: `uia-seg${s.sort === value ? ' uia-on' : ''}`, 'aria-pressed': String(s.sort === value),
        onclick: () => { home().sort = value; saveSettings(); render(); },
    }, icon(iconName), h('span', { text: label })));

    const hasScenario = typeof ctx().SlashCommandParser?.commands?.['ug-scenario']?.callback === 'function';
    const hasTemporary = Boolean(nativeTemporaryChatButton());

    return h('header', { class: 'uia-home-header' },
        h('h2', { class: 'uia-home-title' }, icon('fa-book-bookmark'), h('span', { text: viewHidden ? 'Hidden stories' : 'Stories' })),
        search,
        h('div', { class: 'uia-segmented', role: 'group', 'aria-label': 'Sort stories' }, sortButtons),
        h('button', {
            type: 'button', class: `uia-view-hidden${viewHidden ? ' uia-on' : ''}`, 'aria-pressed': String(viewHidden),
            title: viewHidden ? 'Showing only hidden stories. Click to show the others.' : 'Show only hidden stories',
            onclick: () => { viewHidden = !viewHidden; render(); },
        }, icon(viewHidden ? 'fa-eye' : 'fa-eye-slash'), h('span', { text: 'View hidden' })),
        h('div', { class: 'uia-home-actions' },
            hasScenario ? h('button', { type: 'button', class: 'menu_button menu_button_icon', title: 'Start a new story with UniversalGenerator', onclick: startScenario }, icon('fa-flag-checkered'), h('span', { text: 'Start Scenario' })) : null,
            hasTemporary ? h('button', { type: 'button', class: 'menu_button menu_button_icon', title: 'A chat with the assistant that isn\'t saved', onclick: () => nativeTemporaryChatButton()?.click() }, icon('fa-comment-dots'), h('span', { text: 'Temporary Chat' })) : null,
            h('button', { type: 'button', class: 'menu_button uia-icon-only', title: 'Reload stories', 'aria-label': 'Reload stories', onclick: () => refresh() }, icon('fa-rotate'))));
}

function renderBody() {
    const root = document.getElementById(HOME_ID);
    if (!root) return;
    closePopover();
    const body = root.querySelector('.uia-home-body');
    body.replaceChildren();
    if (!lastData) {
        body.append(h('div', { class: 'uia-empty' }, icon('fa-spinner fa-spin'), ' Loading stories…'));
        return;
    }
    renderGrid(body);
    const hiddenCount = lastData.stacks.filter((s) => s.hidden).length;
    const shown = lastData.stacks.length - hiddenCount;
    const notes = viewHidden
        ? [`${hiddenCount} hidden stor${hiddenCount === 1 ? 'y' : 'ies'}`]
        : [`${shown} stor${shown === 1 ? 'y' : 'ies'}`];
    if (!viewHidden && hiddenCount) notes.push(`${hiddenCount} hidden`);
    if (lastData.emptyCount) notes.push(`${lastData.emptyCount} empty chat${lastData.emptyCount === 1 ? '' : 's'} hidden`);
    if (lastData.loaded >= maxChats()) notes.push(`showing the ${maxChats()} most recent chats (change in Extensions → UI Additions)`);
    body.append(h('p', { class: 'uia-home-foot', text: notes.join(' · ') }));
}

function render() {
    const root = document.getElementById(HOME_ID);
    if (!root) return;
    root.style.setProperty('--uia-home-scale', String(homeScale() / 100));
    const focusedSearch = document.activeElement?.classList?.contains('uia-search');
    root.replaceChildren(header(), h('div', { class: 'uia-home-body' }));
    if (focusedSearch) {
        const input = root.querySelector('.uia-search');
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
    }
    renderBody();
}

async function refresh() {
    const seq = ++loadSeq;
    try {
        const chats = await fetchChats();
        if (seq !== loadSeq) return;
        lastData = { ...buildStacks(chats), loaded: chats.length };
    } catch (error) {
        console.error('[UI Additions] Could not load stories', error);
        if (seq !== loadSeq) return;
        lastData = lastData ?? { stacks: [], emptyCount: 0, loaded: 0 };
        toast.error('Could not load your stories. See the browser console.');
    }
    render();
}

// ---------------------------------------------------------------------------
// Showing and hiding
// ---------------------------------------------------------------------------

function isHomeShowing() {
    return Boolean(document.getElementById(HOME_ID));
}

/** Show the home page whenever SillyTavern shows its welcome panel. */
function sync() {
    const chat = document.getElementById('chat');
    const welcome = chat?.querySelector(':scope > .welcomePanel');
    const enabled = Boolean(home().enabled);
    let node = document.getElementById(HOME_ID);

    if (!enabled || !welcome) {
        if (node) node.remove();
        document.body.classList.remove(BODY_CLASS);
        closePopover();
        return;
    }

    document.body.classList.add(BODY_CLASS);
    if (!node) {
        node = h('div', { id: HOME_ID, class: 'uia-home' });
        chat.prepend(node);
        chat.scrollTop = 0;
        render();
        refresh();
    } else if (chat.firstElementChild !== node) {
        chat.prepend(node);
    }
}

export function renderHome() {
    sync();
    if (isHomeShowing()) render();
}

export function reloadHome() {
    sync();
    if (isHomeShowing()) refresh();
}

export function initHome() {
    importNativePins();
    const chat = document.getElementById('chat');
    if (chat) {
        new MutationObserver(() => sync()).observe(chat, { childList: true });
    }

    const { eventSource, eventTypes } = ctx();
    const on = (name, handler) => {
        if (eventTypes[name]) eventSource.on(eventTypes[name], handler);
    };
    on('CHAT_RENAMED', onChatRenamed);
    on('CHAT_DELETED', onChatDeleted);
    on('GROUP_CHAT_DELETED', onChatDeleted);
    on('APP_READY', () => sync());

    document.addEventListener('pointerdown', (event) => {
        if (popover && !popover.node.contains(event.target) && !popover.anchor.contains(event.target)) closePopover();
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && popover) {
            const anchor = popover.anchor;
            closePopover();
            anchor?.focus();
        }
    });
    window.addEventListener('resize', closePopover);
    // Close when the page really scrolls away from the card, not on tiny adjustments.
    document.getElementById('chat')?.addEventListener('scroll', () => {
        if (popover && Math.abs(popover.anchor.getBoundingClientRect().top - popover.top) > 12) closePopover();
    }, { passive: true });
    sync();
}
