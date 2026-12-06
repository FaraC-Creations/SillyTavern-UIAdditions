/**
 * Separate Continue (from the SillyTavern-SeparateContinue extension) — a
 * "continue" that writes a new message instead of extending the last one.
 *
 * - Last message from a character: that character, and only that character,
 *   replies in a new message, with a one-shot prompt (default "[continue]")
 *   injected after the chat. In a group this ignores the group's reply order
 *   completely (the speaker is pinned the same way /trigger pins it).
 * - Last message from your persona: SillyTavern's Impersonate writes your
 *   persona's next message, which is then posted as your persona.
 *
 * Hidden messages and /sys notes are skipped when looking for the last message.
 */

import * as Script from '../../../../script.js';
import { ctx, rootSettings, toast } from './shared.js';
import { EXT, fw } from './fw.js';

const PROMPT_KEY = 'SEPARATE_CONTINUE';
const LOG = '[UI Additions: Separate Continue]';

const SEP_CONTINUE_DEFAULTS = Object.freeze({
    showInExtensionsMenu: true,
    showInInputBar: false,
    promptText: '[continue]',
    promptRole: 'system', // system | user | assistant
});

// Fallbacks match SillyTavern's enums in script.js, in case the context does not expose them.
const FALLBACK_PROMPT_TYPES = { NONE: -1, IN_PROMPT: 0, IN_CHAT: 1, BEFORE_PROMPT: 2 };
const FALLBACK_PROMPT_ROLES = { SYSTEM: 0, USER: 1, ASSISTANT: 2 };
const BUTTON_TITLE = 'Continue in a new message: the last speaker writes again';

let isRunning = false;

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export function sepSettings() {
    const root = rootSettings();
    if (!root.sepContinue || typeof root.sepContinue !== 'object') root.sepContinue = {};
    for (const [key, value] of Object.entries(SEP_CONTINUE_DEFAULTS)) {
        if (root.sepContinue[key] === undefined) root.sepContinue[key] = value;
    }
    return root.sepContinue;
}

// ---------------------------------------------------------------------------
// Prompt injection
// ---------------------------------------------------------------------------

function promptTypes() {
    return ctx().extension_prompt_types ?? FALLBACK_PROMPT_TYPES;
}

function roleValue(role) {
    const roles = ctx().extension_prompt_roles ?? FALLBACK_PROMPT_ROLES;
    if (role === 'user') return roles.USER;
    if (role === 'assistant') return roles.ASSISTANT;
    return roles.SYSTEM;
}

/** Inject the one-shot prompt at depth 0 (after all chat history). */
function setInjection() {
    const s = sepSettings();
    const text = String(s.promptText ?? '').trim() || SEP_CONTINUE_DEFAULTS.promptText;
    ctx().setExtensionPrompt(PROMPT_KEY, text, promptTypes().IN_CHAT, 0, false, roleValue(s.promptRole));
}

/** Remove the injection so it never leaks into normal generations. */
function clearInjection() {
    try {
        ctx().setExtensionPrompt(PROMPT_KEY, '', promptTypes().IN_CHAT, 0);
    } catch (error) {
        console.warn(LOG, 'Failed to clear injection', error);
    }
}

// ---------------------------------------------------------------------------
// Who spoke last
// ---------------------------------------------------------------------------

function isGenerating() {
    const stop = document.getElementById('mes_stop');
    return Boolean(stop) && stop.offsetParent !== null && getComputedStyle(stop).display !== 'none';
}

function inGroup() {
    const c = ctx();
    return c.groupId !== undefined && c.groupId !== null && c.groupId !== '';
}

function hasOpenChat() {
    const c = ctx();
    return (c.characterId !== undefined && c.characterId !== null) || inGroup();
}

/** Hidden messages, /sys notes and other system messages don't count as anyone speaking. */
function isSpeech(message) {
    return Boolean(message) && !message.is_system && !message.extra?.type;
}

/**
 * The last visible speaker: { kind: 'user' } or { kind: 'character', chid, name }, or
 * { kind: 'missing', name } if that character is gone, or null if nobody has spoken.
 */
function lastSpeaker() {
    const c = ctx();
    const chat = Array.isArray(c.chat) ? c.chat : [];
    for (let i = chat.length - 1; i >= 0; i--) {
        const message = chat[i];
        if (!isSpeech(message)) continue;
        if (message.is_user) return { kind: 'user' };
        if (inGroup()) {
            const group = c.groups?.find((g) => String(g.id) === String(c.groupId));
            // Group messages record the speaker's avatar; fall back to the name.
            let avatar = message.original_avatar;
            if (!avatar || !group?.members?.includes(avatar)) {
                avatar = group?.members?.find((a) => c.characters.find((ch) => ch.avatar === a)?.name === message.name);
            }
            const chid = avatar ? c.characters.findIndex((ch) => ch.avatar === avatar) : -1;
            if (chid === -1 || !group?.members?.includes(avatar)) return { kind: 'missing', name: message.name };
            return { kind: 'character', chid, name: c.characters[chid].name };
        }
        const chid = Number(c.characterId);
        return { kind: 'character', chid, name: c.characters[chid]?.name ?? message.name };
    }
    return null;
}

// ---------------------------------------------------------------------------
// The action
// ---------------------------------------------------------------------------

async function separateContinue() {
    if (isRunning || isGenerating()) {
        toast.info('A generation is already in progress.');
        return;
    }
    if (!hasOpenChat()) {
        toast.warning('Open a chat first.');
        return;
    }
    const speaker = lastSpeaker();
    if (!speaker) {
        toast.info('Nobody has said anything yet, so there\'s nothing to continue.');
        return;
    }
    if (speaker.kind === 'missing') {
        toast.warning(`${speaker.name} spoke last but isn't in this group any more.`);
        return;
    }

    const c = ctx();
    const textarea = $('#send_textarea');
    // A generation would send whatever is in the input box, and Impersonate writes into it.
    // Set the user's text aside and put it back afterwards.
    const stashed = String(textarea.val() ?? '');
    if (stashed) textarea.val('').trigger('input');

    let stopped = false;
    const onStopped = () => { stopped = true; };
    const stopEvent = c.eventTypes?.GENERATION_STOPPED;
    if (stopEvent) c.eventSource.on(stopEvent, onStopped);

    isRunning = true;
    setButtonsBusy(true);
    try {
        if (speaker.kind === 'character') {
            setInjection();
            // Pinning the speaker makes exactly this character reply, whatever the group's order.
            await c.generate('normal', { force_chid: speaker.chid });
        } else {
            // The persona spoke last: a standard Impersonate, then post the result as the persona.
            await c.generate('impersonate');
            const text = String(textarea.val() ?? '').trim();
            if (text && !stopped) {
                textarea.val('').trigger('input');
                if (typeof Script.sendMessageAsUser !== 'function') throw new Error('This SillyTavern version can\'t post a message as your persona.');
                await Script.sendMessageAsUser(text, '');
            } else if (text && stopped && stashed) {
                // Stopped: leave what was written for the user, after their own text.
                textarea.val(`${stashed}\n${text}`).trigger('input');
            }
        }
    } catch (error) {
        console.error(LOG, 'Generation failed', error);
        toast.error(String(error?.message ?? error));
    } finally {
        clearInjection();
        if (stopEvent) c.eventSource.removeListener?.(stopEvent, onStopped);
        isRunning = false;
        setButtonsBusy(false);
        if (stashed && !String(textarea.val() ?? '')) textarea.val(stashed).trigger('input');
    }
}

// ---------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------

let removeBarButton = null;

function addMenuItem() {
    if (document.getElementById('separate_continue_menu_item')) return;
    const item = fw().entry.addWandItem({ id: 'separate_continue_menu_item', label: 'Continue (new message)', icon: 'fa-angles-right', onClick: () => separateContinue() });
    if (item) item.title = BUTTON_TITLE;
}

/** The » button, in the framework's slot right of the wand (fixed order, D41). */
function addBarButton() {
    if (removeBarButton) return;
    const button = $(`<div id="separate_continue_bar_button" class="fa-solid fa-angles-right interactable" title="${BUTTON_TITLE}" tabindex="0" role="button"></div>`);
    button.on('click', () => separateContinue());
    button.on('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            separateContinue();
        }
    });
    removeBarButton = fw().entry.addInputButton({ ext: EXT, id: 'separate-continue', priority: 60, element: button[0], label: 'Separate Continue' });
}

function setButtonsBusy(busy) {
    $('#separate_continue_bar_button, #separate_continue_menu_item').toggleClass('separate-continue-busy', busy);
}

export function applySepContinueButtons() {
    const s = sepSettings();
    if (s.showInExtensionsMenu) addMenuItem();
    else $('#separate_continue_menu_item').remove();
    if (s.showInInputBar) addBarButton();
    else if (removeBarButton) { removeBarButton(); removeBarButton = null; }
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

function registerSlashCommand() {
    fw().entry.registerCommand(EXT, {
        name: 'sepcontinue',
        callback: async () => {
            await separateContinue();
            return '';
        },
        helpString: 'Continue in a new message: the last speaker writes again (UI Additions: Separate Continue).',
    });
}

export function initSeparateContinue() {
    sepSettings();
    clearInjection();
    applySepContinueButtons();
    registerSlashCommand();

    const { eventSource, eventTypes } = ctx();
    const clearIfIdle = () => { if (!isRunning) clearInjection(); };
    if (eventTypes.CHAT_CHANGED) eventSource.on(eventTypes.CHAT_CHANGED, () => clearInjection());
    if (eventTypes.GENERATION_STOPPED) eventSource.on(eventTypes.GENERATION_STOPPED, () => clearInjection());
    if (eventTypes.GENERATION_ENDED) eventSource.on(eventTypes.GENERATION_ENDED, clearIfIdle);
}
