/**
 * TTS player bar.
 *
 * A player bar above the chat input that controls the built-in TTS extension's audio
 * element (#tts_audio): narrate latest message, previous / play-pause / next, seek, clip list,
 * Auto Generation toggle, volume. Its settings are in UI Additions' drawer.
 *
 * It is the Extension Framework's full player (decision D38): text read aloud by other
 * extensions (e.g. UniversalGenerator's Read aloud) plays through it and shows in the clip list,
 * marked as a generator clip. Auto-advance stays within chat clips or within generator clips
 * (D39): playing chat clip 3 of chat, chat, chat, generator, chat moves on to clip 5.
 *
 * It changes no core files. It observes and drives the <audio> element the
 * TTS extension already plays through, and clicks the TTS extension's own
 * controls (message narrate button, Auto Generation box).
 *
 * Notes on how the built-in TTS behaves (public/scripts/extensions/tts/index.js):
 *  - Clips are loaded by setting audioElement.src (base64 data: URL for blobs).
 *  - The next queued clip only starts after the 'ended' event, so pausing
 *    holds the queue.
 *  - playAudioData() adds a new 'canplay' listener that calls play() for every
 *    clip and never removes it. 'canplay' can fire again after a seek, which
 *    would un-pause a paused clip. This extension blocks those calls while the
 *    user has paused.
 *  - resetTtsPlayback() (Stop, swipe, chat change, delete) sets src = ''. The
 *    narrate/stop buttons briefly set src to /sounds/silence.mp3.
 *  - Narrating a message is a delegated click handler on '.mes_narrate'
 *    (onNarrateOneMessage) that copies the message synchronously.
 *  - Auto Generation is onMessageEvent(), registered with makeLast on
 *    USER_MESSAGE_RENDERED / CHARACTER_MESSAGE_RENDERED. It skips messages
 *    with is_system, and copies the message synchronously.
 *  - The voice map only holds [Default Voice], the user and the chat's
 *    characters, so a narrator ("System") message fails with "not in
 *    voicemap". The voice map is private to the TTS extension.
 *
 * System messages: narrator (/sys) and comment (/comment) messages are shown
 * to TTS as ordinary [Default Voice] messages, only for the instant the TTS
 * extension copies them, then restored. The change is never saved or shown.
 *
 * Persona messages: Auto Generation follows the TTS "Narrate user messages"
 * setting.
 *
 * Unassigned speakers: the voice map is only rebuilt on chat change, so a
 * persona switched to mid-chat (or a speaker no longer in the chat) isn't in
 * it and TTS fails with "not in voicemap". Any speaker missing from the voice
 * map is voiced with [Default Voice] instead, using the same temporary swap.
 * The voice map's names are read from the TTS settings panel.
 */

import { rootSettings, saveSettings, getScale, setScale, toast } from './shared.js';
import { EXT, fw } from './fw.js';

const SILENCE_SRC = '/sounds/silence.mp3';
const DEFAULT_VOICE = '[Default Voice]';
const DEFAULT_SETTINGS = Object.freeze({ enabled: true, visible: true, maxClips: 10 });
export const CLIPS_MIN = 1;
export const CLIPS_MAX = 50;
const PENDING_GRACE_MS = 3000;     // ignore "TTS idle" this long after clicking narrate
const PENDING_TIMEOUT_MS = 180000; // give up on the spinner after this long

/** @type {HTMLAudioElement|null} */
let audio = null;
/** @type {HTMLElement|null} */
let bar = null;
const ui = {};

let userPaused = false;   // true while the user has paused via the bar
let scrubbing = false;    // true while the seek slider is being dragged
let closing = false;      // true while the close button finishes the current clip
let pending = false;      // true while waiting for audio after the narrate button
let pendingSince = 0;
let pendingTimer = null;
let jobsInFlight = 0;     // TTS jobs between TTS_JOB_STARTED and TTS_JOB_COMPLETE
let suppressed = false;   // after close: keep leftover TTS audio from playing
let suppressSince = 0;
let suppressTimer = null;
let selfStopClick = false; // true while this extension clicks the TTS Stop item
const SUPPRESS_TIMEOUT_MS = 180000;

/**
 * @typedef {object} ClipEntry
 * @property {number} seq          Unique id
 * @property {number|null} messageId
 * @property {string} speaker
 * @property {string} text          Text that was spoken
 * @property {string|null} mesText  Message text when captured (for reuse)
 * @property {number|null} swipeId
 * @property {string} url           Playable URL (object URL or provider string)
 * @property {boolean} owned        Whether url is an object URL we must revoke
 * @property {number} duration
 * @property {string|null} fp      Fingerprint of the src the TTS extension sets for it
 * @property {boolean} loaded       Already loaded by the TTS extension (or played here)
 * @property {boolean} dropped      Cancelled before the TTS extension played it
 * @property {'chat'|'generator'} kind  A chat message, or text read aloud from an extension's window
 */

/** @type {ClipEntry[]} oldest first */
const library = [];
let nextSeq = 1;
let currentSeq = null;          // library entry loaded in the audio element
let waiting = false;            // Auto on, last stored clip finished: waiting for the next one
let waitTimer = null;
let unmatchedSrc = null;        // TTS-loaded src not yet matched to a stored clip
const WAIT_FALLBACK_MS = 4000;  // if TTS hasn't played a new clip by then, play it here
let ownSrc = null;              // src this extension set (library replay)
const deferredRevokes = new Set();

const ctx = () => SillyTavern.getContext();

/** Text other extensions asked the framework to read aloud, waiting for its audio. */
let generatorSpeak = null; // { ext, at }
const GENERATOR_WINDOW_MS = 180000;

//################//
//    Settings    //
//################//

/** The player bar's settings in UI Additions' settings. */
export function getSettings() {
    const root = rootSettings();
    if (!root.ttsBar || typeof root.ttsBar !== 'object') root.ttsBar = {};
    const settings = root.ttsBar;
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        if (!(key in settings)) settings[key] = value;
    }
    return settings;
}

function clamp(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

const clampClips = (v) => Math.round(clamp(v, CLIPS_MIN, CLIPS_MAX, DEFAULT_SETTINGS.maxClips));

//################//
//    Helpers     //
//################//

function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
}

function nativePlay() {
    return HTMLMediaElement.prototype.play.call(audio).catch((err) => {
        if (err?.name !== 'AbortError') console.warn('[UI Additions: TTS player bar] play() was rejected:', err);
    });
}

function isTtsEnabled() {
    return !!ctx().extensionSettings?.tts?.enabled;
}

/** Whether the audio element currently holds a real TTS clip. */
function hasPlayableClip() {
    if (!audio) return false;
    const src = audio.getAttribute('src');
    if (!src) return false;
    if (src === SILENCE_SRC || src.endsWith(SILENCE_SRC)) return false;
    if (audio.error) return false;
    return true;
}

function hasSeekableDuration() {
    return hasPlayableClip() && Number.isFinite(audio.duration) && audio.duration > 0;
}

function setFill(input) {
    const min = Number(input.min) || 0;
    const max = Number(input.max) || 0;
    const value = Number(input.value) || 0;
    const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
    input.style.setProperty('--tts-pb-fill', `${Math.min(100, Math.max(0, pct))}%`);
}

function hasText(message) {
    const text = String(message?.mes ?? '').trim();
    return !!text && text !== '...';
}

/** Narrator (/sys) or comment (/comment) message that the player can see. */
function isSystemNarratable(message) {
    if (!message || message.is_user) return false;
    const type = message.extra?.type;
    if (type === 'narrator') return !message.is_system; // is_system here means hidden
    if (type === 'comment') return true;               // comments are always is_system
    return false;
}

/** Message sent by a persona (the user), not hidden. */
function isPersonaMessage(message) {
    return !!message && !!message.is_user && !message.is_system;
}

function isCharacterMessage(message) {
    if (!message || message.is_user || message.is_system) return false;
    if (message.extra?.type === 'narrator') return false;
    if (message.name === 'SillyTavern System') return false;
    return true;
}

//##########################//
//  System message support  //
//##########################//

let swapState = null; // saved originals while a swap is applied

const MULTI_VOICE_SUFFIXES = ['("Quotes")', '(*Text inside asterisks*)', '(Other text)'];

/** Names currently in the TTS voice map, read from its settings panel. */
function getVoiceMapNames() {
    const names = new Set();
    for (const el of document.querySelectorAll('#tts_voicemap_block .tts_voicemap_block_char > span')) {
        const name = el.textContent?.trim();
        if (name) names.add(name);
    }
    return names;
}

/** Whether TTS has a voice map entry for this speaker. Unknown map: assume yes. */
function hasVoiceMapEntry(name) {
    if (!name || name === DEFAULT_VOICE) return true;
    const names = getVoiceMapNames();
    if (!names.size) return true; // voice map not loaded; don't interfere
    if (ctx().extensionSettings?.tts?.multi_voice_enabled) {
        return MULTI_VOICE_SUFFIXES.every((suffix) => names.has(`${name} ${suffix}`));
    }
    return names.has(name);
}

/**
 * The temporary changes that let the TTS extension narrate this message.
 * @param {object} message Chat message
 * @returns {Array<[object, string, any]>|null} [object, key, temporary value]
 */
function getSwapProps(message) {
    if (isSystemNarratable(message)) {
        return [[message, 'name', DEFAULT_VOICE], [message, 'is_system', false]];
    }
    if (message && !message.is_system && !hasVoiceMapEntry(message.name)) {
        return [[message, 'name', DEFAULT_VOICE]];
    }
    return null;
}

function applySwap(props) {
    restoreSwap();
    swapState = props.map(([obj, key, value]) => {
        const saved = { obj, key, had: Object.prototype.hasOwnProperty.call(obj, key), value: obj[key] };
        obj[key] = value;
        return saved;
    });
}

function restoreSwap() {
    if (!swapState) return;
    const saved = swapState;
    swapState = null;
    for (const { obj, key, had, value } of saved.reverse()) {
        if (had) obj[key] = value; else delete obj[key];
    }
}

/** Capture-phase listener: runs before the TTS extension's narrate handler. */
function onNarrateClickCapture(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (!selfStopClick && target.closest('#ttsExtensionMenuItem')) {
        onUserNarrateRequest();
        return;
    }
    if (target.closest('#ttsExtensionNarrateAll')) {
        onUserNarrateRequest();
        // "Narrate All Chat" copies every visible message synchronously.
        const props = [];
        for (const message of ctx().chat ?? []) {
            if (!message || message.is_system) continue; // it skips these itself
            props.push(...(getSwapProps(message) ?? []));
        }
        if (props.length) {
            applySwap(props);
            setTimeout(restoreSwap, 0);
        }
        return;
    }
    const button = target.closest('.mes_narrate');
    if (button) onUserNarrateRequest();
    if (!button) return;
    const id = Number(button.closest('.mes')?.getAttribute('mesid'));
    if (!Number.isInteger(id)) return;
    const props = getSwapProps(ctx().chat?.[id]);
    if (!props) return;
    applySwap(props);
    // Restored by the window bubble listener (after the TTS handler on
    // document), with a timeout as a safety net.
    setTimeout(restoreSwap, 0);
}

/**
 * Make Auto Generation narrate system messages. The TTS extension's listener
 * is wrapped so the swap lasts for its synchronous part only. If it can't be
 * found, fall back to swapping in a first listener and restoring in a last one.
 */
function installAutoGenerationSupport() {
    const { eventSource } = ctx();
    const types = ctx().eventTypes ?? ctx().event_types ?? {};
    const eventNames = [types.CHARACTER_MESSAGE_RENDERED, types.USER_MESSAGE_RENDERED].filter(Boolean);
    if (!eventSource || !eventNames.length) {
        console.warn('[UI Additions: TTS player bar] Event source not found; Auto Generation will not use the voice fallbacks.');
        return;
    }

    let wrappedCount = 0;
    let fallbackCount = 0;
    for (const type of eventNames) {
        const listeners = eventSource.events?.[type];
        const index = Array.isArray(listeners)
            ? listeners.findIndex((fn) => typeof fn === 'function' && /\bonMessageEvent\b/.test(String(fn)))
            : -1;
        if (index >= 0) {
            const original = listeners[index];
            listeners[index] = function (messageId, ...rest) {
                const props = getSwapProps(ctx().chat?.[messageId]);
                if (!props) {
                    return original.call(this, messageId, ...rest);
                }
                applySwap(props);
                try {
                    return original.call(this, messageId, ...rest);
                } finally {
                    restoreSwap();
                }
            };
            wrappedCount++;
        } else if (typeof eventSource.makeFirst === 'function') {
            eventSource.makeFirst(type, (messageId) => {
                const props = getSwapProps(ctx().chat?.[messageId]);
                if (props) applySwap(props);
            });
            eventSource.on(type, restoreSwap); // appended after the TTS listener
            fallbackCount++;
        }
    }

    if (wrappedCount === eventNames.length) {
        console.info('[UI Additions: TTS player bar] Auto Generation extended to system, persona and unassigned-voice messages.');
    } else if (wrappedCount + fallbackCount > 0) {
        console.info('[UI Additions: TTS player bar] Auto Generation extended to system, persona and unassigned-voice messages (fallback mode).');
    } else {
        console.warn('[UI Additions: TTS player bar] Could not hook Auto Generation; Auto Generation will not use the voice fallbacks.');
    }
}

//################//
//  Clip library  //
//################//

function findEntry(seq) {
    return library.find((e) => e.seq === seq) ?? null;
}

/**
 * Short fingerprint of a (possibly very long) data: URL, so clips are matched
 * by their audio data instead of by arrival order.
 */
function fingerprint(src) {
    if (!src) return '';
    const mid = Math.floor(src.length / 2);
    return `${src.length}|${src.slice(-400)}|${src.slice(mid, mid + 200)}`;
}

/** Whether the TTS extension still has captured clips it hasn't played. */
function awaitingTts() {
    return library.some((e) => !e.loaded && !e.dropped);
}

/** Work out which stored clip the TTS extension just loaded. */
function matchTtsSrc(src) {
    const fp = fingerprint(src);
    let entry = library.find((e) => !e.loaded && !e.dropped && e.fp === fp)
        ?? library.find((e) => e.fp === fp);
    if (!entry) {
        const unloaded = library.filter((e) => !e.loaded && !e.dropped);
        if (unloaded.some((e) => e.fp === null)) {
            unmatchedSrc = src; // fingerprints still being worked out; matched in setFingerprint()
            return null;
        }
        entry = unloaded[0] ?? null; // last resort: arrival order
        if (!entry) {
            unmatchedSrc = src; // its clip hasn't been captured yet; matched when it is
            return null;
        }
    }
    unmatchedSrc = null;
    entry.loaded = true;
    return entry;
}

function setFingerprint(entry, fp) {
    entry.fp = fp;
    if (unmatchedSrc && audio && audio.getAttribute('src') === unmatchedSrc) {
        const matched = matchTtsSrc(unmatchedSrc);
        if (matched) {
            currentSeq = matched.seq;
            renderList();
            updateNavButtons();
        }
    }
}

function startWaiting() {
    waiting = true;
}

function stopWaiting() {
    waiting = false;
    clearTimeout(waitTimer);
    waitTimer = null;
}

function currentIndex() {
    return library.findIndex((e) => e.seq === currentSeq);
}

function releaseEntry(entry) {
    if (!entry.owned) return;
    if (audio && audio.getAttribute('src') === entry.url) {
        deferredRevokes.add(entry.url);
    } else {
        URL.revokeObjectURL(entry.url);
    }
}

function flushDeferredRevokes() {
    const src = audio?.getAttribute('src');
    for (const url of deferredRevokes) {
        if (url !== src) {
            URL.revokeObjectURL(url);
            deferredRevokes.delete(url);
        }
    }
}

function trimLibrary() {
    const max = clampClips(getSettings().maxClips);
    while (library.length > max) {
        releaseEntry(library.shift());
    }
}

function clearLibrary() {
    for (const entry of library) releaseEntry(entry);
    library.length = 0;
    unmatchedSrc = null;
    stopWaiting();
    currentSeq = null;
    renderList();
    updateNavButtons();
}

function probeDuration(entry) {
    const probe = new Audio();
    probe.preload = 'metadata';
    probe.addEventListener('loadedmetadata', () => {
        entry.duration = probe.duration;
        probe.removeAttribute('src');
        renderList();
    }, { once: true });
    probe.src = entry.url;
}

function onTtsAudioReady(data) {
    clearPending();
    const payload = data?.audio;
    let url;
    let owned = false;
    if (payload instanceof Blob) {
        url = URL.createObjectURL(payload);
        owned = true;
    } else if (typeof payload === 'string' && payload) {
        url = payload;
    } else {
        return;
    }

    const rawId = data?.messageId;
    const messageId = rawId === null || rawId === undefined || rawId === '' ? null : Number(rawId);
    const message = Number.isInteger(messageId) ? ctx().chat?.[messageId] : null;
    // Audio with no chat message, shortly after an extension asked to read text aloud: a generator clip.
    const fromGenerator = !message && generatorSpeak && Date.now() - generatorSpeak.at < GENERATOR_WINDOW_MS;
    const speaker = fromGenerator
        ? generatorSpeak.ext
        : message?.name ?? (data?.characterName && data.characterName !== DEFAULT_VOICE ? data.characterName : 'Narration');

    /** @type {ClipEntry} */
    const entry = {
        seq: nextSeq++,
        messageId: Number.isInteger(messageId) ? messageId : null,
        speaker,
        text: String(data?.text ?? message?.mes ?? ''),
        mesText: message ? String(message.mes ?? '') : null,
        swipeId: message?.swipe_id ?? null,
        url,
        owned,
        duration: NaN,
        fp: null,
        loaded: false,
        dropped: false,
        kind: fromGenerator ? 'generator' : 'chat',
    };
    library.push(entry);
    probeDuration(entry);
    if (payload instanceof Blob) {
        // The TTS extension plays blobs as base64 data: URLs; work out the same one.
        const reader = new FileReader();
        reader.onload = () => setFingerprint(entry, fingerprint(String(reader.result)));
        reader.onerror = () => setFingerprint(entry, '');
        reader.readAsDataURL(payload);
    } else {
        setFingerprint(entry, fingerprint(url));
    }
    if (waiting) {
        // Waiting after the last clip: the TTS extension normally plays this
        // itself. If it hasn't by the time it's idle, play it from here.
        clearTimeout(waitTimer);
        waitTimer = setTimeout(() => waitFallback(entry), WAIT_FALLBACK_MS);
    }
    trimLibrary();
    renderList();
    updateNavButtons();
}

function waitFallback(entry) {
    waitTimer = null;
    if (!waiting || !isAutoOn() || entry.loaded || entry.dropped || !findEntry(entry.seq)) return;
    const icon = document.getElementById('tts_media_control');
    const ttsIdle = icon ? !icon.classList.contains('fa-stop-circle') : true;
    const nothingPlaying = audio.paused || audio.ended || !hasPlayableClip();
    if (!ttsIdle || !nothingPlaying || jobsInFlight > 0) {
        waitTimer = setTimeout(() => waitFallback(entry), 1000);
        return;
    }
    entry.loaded = true;
    playEntry(entry);
}

/** Load a stored clip into the audio element and play it. */
function playEntry(entry) {
    if (!entry || !audio) return;
    stopWaiting();
    userPaused = false;
    currentSeq = entry.seq;
    ownSrc = entry.url;
    audio.src = entry.url;
    nativePlay();
    renderList();
    updateNavButtons();
}

function onPrevClick() {
    const index = currentIndex();
    const target = index > 0 ? library[index - 1] : (index < 0 ? library.at(-1) : null);
    playEntry(target);
}

function onNextClick() {
    const index = currentIndex();
    if (index >= 0) playEntry(library[index + 1]);
}

/**
 * With Auto on, continue from a finished stored clip to the next one. After
 * the last one, wait for the next clip (never go back to the start).
 */
function onEndedChain() {
    if (closing || !isAutoOn()) return;
    if (awaitingTts()) return; // the TTS extension has newer audio to play itself
    const index = currentIndex();
    if (index < 0) return;
    // Stay within the same kind: chat clips skip generator clips, and the other way (D39).
    const kind = library[index].kind;
    const next = library.slice(index + 1).find((e) => e.kind === kind);
    if (!next) {
        if (kind === 'chat') startWaiting();
        return;
    }
    const srcAtEnd = audio.getAttribute('src');
    setTimeout(() => {
        // Skip if the TTS extension loaded something in the meantime.
        if (audio.getAttribute('src') !== srcAtEnd || awaitingTts()) return;
        playEntry(next);
    }, 0);
}

//################//
//   Clip list    //
//################//

function renderList() {
    if (!ui.list) return;
    ui.listBody.replaceChildren();
    ui.listButton.disabled = false;
    if (!library.length) {
        const empty = document.createElement('div');
        empty.className = 'tts-pb-list-empty';
        empty.textContent = 'No clips yet.';
        ui.listBody.append(empty);
        return;
    }
    library.forEach((entry, i) => {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'tts-pb-row';
        row.classList.toggle('tts-pb-row--current', entry.seq === currentSeq);
        row.dataset.seq = String(entry.seq);

        const num = document.createElement('span');
        num.className = 'tts-pb-row-num';
        num.textContent = String(i + 1);

        const main = document.createElement('span');
        main.className = 'tts-pb-row-main';
        const head = document.createElement('span');
        head.className = 'tts-pb-row-head';
        const name = document.createElement('b');
        name.textContent = entry.speaker;
        if (entry.kind === 'generator') {
            const tag = document.createElement('span');
            tag.className = 'tts-pb-row-tag';
            tag.textContent = 'read aloud';
            name.append(' ', tag);
        }
        const dur = document.createElement('span');
        dur.className = 'tts-pb-row-dur';
        dur.textContent = formatTime(entry.duration);
        head.append(name, dur);
        const text = document.createElement('span');
        text.className = 'tts-pb-row-text';
        text.textContent = entry.text.replace(/\s+/g, ' ').trim() || '(no text)';
        text.title = entry.text;
        main.append(head, text);

        row.append(num, main);
        row.addEventListener('click', () => {
            playEntry(findEntry(entry.seq));
            closeList();
        });
        ui.listBody.append(row);
    });
}

function openList() {
    renderList();
    ui.list.hidden = false;
    ui.listButton.classList.add('tts-pb-active');
    ui.listButton.setAttribute('aria-expanded', 'true');
    const current = ui.listBody.querySelector('.tts-pb-row--current');
    (current ?? ui.listBody.lastElementChild)?.scrollIntoView({ block: 'nearest' });
}

function closeList() {
    if (!ui.list || ui.list.hidden) return;
    ui.list.hidden = true;
    ui.listButton.classList.remove('tts-pb-active');
    ui.listButton.setAttribute('aria-expanded', 'false');
}

function onListButtonClick() {
    if (ui.list.hidden) openList(); else closeList();
}

function onDocumentClick(event) {
    if (!ui.list || ui.list.hidden) return;
    const target = event.target;
    if (target instanceof Node && (ui.list.contains(target) || ui.listButton.contains(target))) return;
    closeList();
}

//################//
//   UI updates   //
//################//

function updateVisibility() {
    const show = !!audio && isTtsEnabled() && getSettings().visible && getSettings().enabled;
    bar.classList.toggle('tts-pb--hidden', !show);
    if (!show) closeList();
    updateMenuItem();
}

function updateMenuItem() {
    if (!ui.menuItem) return;
    const visible = !!getSettings().visible;
    const label = visible ? 'Hide TTS Player Bar' : 'Show TTS Player Bar';
    ui.menuLabel.textContent = label;
    ui.menuItem.title = label;
    ui.menuItem.style.display = isTtsEnabled() ? '' : 'none';
}

/** "Show/Hide TTS Player Bar" item in the wand (extensions) menu, under the TTS items. */
function buildMenuItem() {
    let container = document.getElementById('tts_wand_container');
    if (!container) {
        const menu = document.getElementById('extensionsMenu');
        if (!menu) {
            console.warn('[UI Additions: TTS player bar] Extensions menu not found; menu item not added.');
            return;
        }
        container = document.createElement('div');
        container.id = 'tts_pb_wand_container';
        container.className = 'extension_container';
        menu.append(container);
    }
    const item = document.createElement('div');
    item.id = 'tts_pb_menu_item';
    item.className = 'list-group-item flex-container flexGap5';
    item.innerHTML = `
        <div class="extensionsMenuExtensionButton fa-solid fa-sliders"></div>
        <span class="tts-pb-menu-label">Hide TTS Player Bar</span>`;
    item.addEventListener('click', () => setVisible(!getSettings().visible));
    container.append(item);
    ui.menuItem = item;
    ui.menuLabel = item.querySelector('.tts-pb-menu-label');
    updateMenuItem();
}

export function setVisible(visible) {
    if (visible) endSuppress();
    const settings = getSettings();
    if (settings.visible !== visible) {
        settings.visible = visible;
        saveSettings();
    }
    updateVisibility();
    document.dispatchEvent(new CustomEvent('uia-tts-bar-changed'));
}

function updatePlayButton() {
    const clip = hasPlayableClip();
    const playing = clip && !audio.paused && !audio.ended;
    ui.play.disabled = !clip;
    ui.playIcon.className = playing ? 'fa-solid fa-pause' : 'fa-solid fa-play';
    const label = !clip ? 'No clip loaded' : (playing ? 'Pause' : 'Play');
    ui.play.title = label;
    ui.play.setAttribute('aria-label', label);
    bar.classList.toggle('tts-pb--empty', !clip);
}

function updateNavButtons() {
    if (!ui.prev) return;
    const index = currentIndex();
    const hasPrev = index > 0 || (index < 0 && library.length > 0);
    const hasNext = index >= 0 && index < library.length - 1;
    ui.prev.disabled = !hasPrev;
    ui.next.disabled = !hasNext;
}

function updateDuration() {
    const seekable = hasSeekableDuration();
    ui.seek.max = seekable ? String(audio.duration) : '0';
    ui.seek.disabled = !seekable;
    ui.duration.textContent = hasPlayableClip() ? formatTime(audio.duration) : '--:--';
    if (seekable) {
        const entry = findEntry(currentSeq);
        if (entry && !Number.isFinite(entry.duration)) {
            entry.duration = audio.duration;
            if (!ui.list.hidden) renderList();
        }
    }
    updateTime();
}

function updateTime() {
    if (!scrubbing) {
        ui.seek.value = String(hasPlayableClip() ? (audio.currentTime || 0) : 0);
    }
    ui.current.textContent = formatTime(Number(ui.seek.value));
    setFill(ui.seek);
}

function updateVolume() {
    ui.volume.value = String(audio.muted ? 0 : audio.volume);
    setFill(ui.volume);
    let icon = 'fa-volume-high';
    if (audio.muted || audio.volume === 0) icon = 'fa-volume-xmark';
    else if (audio.volume < 0.5) icon = 'fa-volume-low';
    ui.muteIcon.className = `fa-solid ${icon}`;
    const label = audio.muted ? 'Unmute' : 'Mute';
    ui.mute.title = label;
    ui.mute.setAttribute('aria-label', label);
}

function updateLatestButton() {
    ui.latestIcon.className = pending ? 'fa-solid fa-spinner fa-spin' : 'fa-solid fa-comment-dots';
    ui.latest.classList.toggle('tts-pb-busy', pending);
    ui.latest.setAttribute('aria-busy', String(pending));
    const label = pending ? 'Generating audio…' : 'Narrate latest message';
    ui.latest.title = label;
    ui.latest.setAttribute('aria-label', label);
}

function getAutoCheckbox() {
    const el = document.getElementById('tts_auto_generation');
    return el instanceof HTMLInputElement ? el : null;
}

function isAutoOn() {
    const cb = getAutoCheckbox();
    if (cb) return cb.checked;
    return !!ctx().extensionSettings?.tts?.auto_generation;
}

function updateAuto() {
    const on = isAutoOn();
    ui.auto.classList.toggle('tts-pb-active', on);
    ui.auto.setAttribute('aria-pressed', String(on));
    ui.auto.title = on
        ? 'Autoplay is ON: new messages are narrated automatically, and stored clips continue to the next one'
        : 'Autoplay is OFF: new messages are not narrated automatically, and playback stops after each clip';
}

export function applyScale() {
    if (bar) bar.style.setProperty('--tts-pb-scale', String(getScale('ttsBar') / 100));
}

function refreshAll() {
    if (!audio) return;
    updateVisibility();
    updatePlayButton();
    updateNavButtons();
    updateDuration();
    updateVolume();
    updateLatestButton();
    updateAuto();
}

//################//
//    Pending     //
//################//

function startPending() {
    if (pending) {
        pendingSince = Date.now(); // a further job: restart the grace period
        return;
    }
    pending = true;
    pendingSince = Date.now();
    clearInterval(pendingTimer);
    pendingTimer = setInterval(checkPending, 500);
    updateLatestButton();
}

function clearPending() {
    if (!pending) return;
    pending = false;
    clearInterval(pendingTimer);
    pendingTimer = null;
    updateLatestButton();
}

/**
 * Fallback for when generation fails or produces nothing (errors are caught
 * inside the TTS extension and fire no event). The TTS wand-menu icon shows
 * 'fa-stop-circle' while TTS is processing or playing; once it goes back to
 * idle without a clip arriving, stop the spinner.
 */
function checkPending() {
    const elapsed = Date.now() - pendingSince;
    if (elapsed > PENDING_TIMEOUT_MS) {
        clearPending();
        return;
    }
    if (elapsed < PENDING_GRACE_MS) return;
    const icon = document.getElementById('tts_media_control');
    if (icon && !icon.classList.contains('fa-stop-circle')) {
        clearPending();
    }
}

//################//
//    Controls    //
//################//

function onPlayClick() {
    stopWaiting();
    if (!hasPlayableClip()) return;
    if (audio.paused || audio.ended) {
        userPaused = false;
        nativePlay();
    } else {
        userPaused = true;
        audio.pause();
    }
}

function onSeekInput() {
    scrubbing = true;
    ui.current.textContent = formatTime(Number(ui.seek.value));
    setFill(ui.seek);
    if (hasSeekableDuration()) {
        audio.currentTime = Number(ui.seek.value);
    }
}

function onSeekEnd() {
    scrubbing = false;
    updateTime();
}

/* Volume and mute are kept per device, shared with the framework's read-aloud (D10). */
const deviceVolume = () => fw().settings.deviceValue('ttsVolume', 1);
function saveVolume() {
    const S = fw().settings;
    if (audio.volume > 0) S.setDeviceValue('ttsVolume', audio.volume);
    S.setDeviceValue('ttsMuted', audio.muted);
}

function onVolumeInput() {
    const value = Math.min(1, Math.max(0, Number(ui.volume.value)));
    audio.volume = value;
    audio.muted = value === 0;
    saveVolume();
}

function onMuteClick() {
    if (audio.muted || audio.volume === 0) {
        audio.muted = false;
        if (audio.volume === 0) audio.volume = deviceVolume() > 0 ? deviceVolume() : 1;
    } else {
        audio.muted = true;
    }
    saveVolume();
}

function onAutoClick() {
    stopWaiting();
    const cb = getAutoCheckbox();
    if (cb) {
        // Same as the user clicking "Auto Generation" in the TTS settings:
        // toggles it and runs the TTS extension's own save handler.
        cb.click();
    } else {
        const tts = ctx().extensionSettings.tts;
        if (tts) {
            tts.auto_generation = !tts.auto_generation;
            saveSettings();
        }
    }
    updateAuto();
}

/** Index of the most recent character, persona or visible system message, or -1. */
function findLatestMessageId() {
    const chat = ctx().chat;
    if (!Array.isArray(chat)) return -1;
    for (let i = chat.length - 1; i >= 0; i--) {
        const message = chat[i];
        if (!hasText(message)) continue;
        if (isCharacterMessage(message) || isPersonaMessage(message) || isSystemNarratable(message)) return i;
    }
    return -1;
}

/** A stored clip for this message, if its text hasn't changed since. */
function findStoredClip(messageId) {
    const message = ctx().chat?.[messageId];
    if (!message) return null;
    return library.find((e) =>
        e.messageId === messageId &&
        e.mesText === String(message.mes ?? '') &&
        e.swipeId === (message.swipe_id ?? null)) ?? null;
}

function onLatestClick() {
    endSuppress();
    const id = findLatestMessageId();
    if (id < 0) {
        toast.info('No message to narrate.');
        return;
    }

    const stored = findStoredClip(id);
    if (stored) {
        playEntry(stored);
        return;
    }

    userPaused = false;
    startPending();

    // Use the message's own narrate button, so the TTS extension runs its
    // normal pipeline (voice map, text filters, provider). System messages
    // are handled by onNarrateClickCapture.
    const button = document.querySelector(`#chat .mes[mesid="${id}"] .mes_narrate`);
    if (button instanceof HTMLElement) {
        button.click();
        return;
    }

    // Message isn't rendered (e.g. a long chat showing only recent messages):
    // use a temporary hidden element that the same handler understands.
    const temp = document.createElement('div');
    temp.className = 'mes tts-pb-temp';
    temp.setAttribute('mesid', String(id));
    temp.style.display = 'none';
    temp.innerHTML = '<div class="mes_narrate"></div>';
    document.body.append(temp);
    try {
        /** @type {HTMLElement} */ (temp.firstElementChild).click();
    } finally {
        temp.remove();
    }
}

/**
 * Full TTS stop, like the built-in "TTS Playback" stop in the wand menu:
 * clears the current clip, the audio queue and queued generation.
 * The built-in item only stops when TTS is busy; when idle it narrates the
 * last message instead, so it's only clicked when TTS is known to be busy.
 */
function stopTts() {
    userPaused = true; // keep the built-in 'canplay' listeners from restarting it
    const src = audio.getAttribute('src');
    const isReplay = !!ownSrc && src === ownSrc;
    const ttsClipActive = hasPlayableClip() && !audio.ended && !isReplay;
    const busy = ttsClipActive || jobsInFlight > 0 || awaitingTts() || (!audio.paused && !isReplay);
    audio.pause();
    const stopItem = document.getElementById('ttsExtensionMenuItem');
    if (busy && stopItem) {
        selfStopClick = true;
        try {
            stopItem.click();
        } finally {
            selfStopClick = false;
        }
    }
    clearPending();
}

/** After close: block audio that was already on its way when the bar was closed. */
function startSuppress() {
    suppressed = true;
    suppressSince = Date.now();
    clearInterval(suppressTimer);
    suppressTimer = setInterval(checkSuppress, 500);
}

function endSuppress() {
    if (!suppressed) return;
    suppressed = false;
    clearInterval(suppressTimer);
    suppressTimer = null;
}

/** Lift the block once TTS is idle and nothing from before the close is still generating. */
function checkSuppress() {
    if (Date.now() - suppressSince > SUPPRESS_TIMEOUT_MS) {
        endSuppress();
        return;
    }
    const icon = document.getElementById('tts_media_control');
    const idle = icon ? !icon.classList.contains('fa-stop-circle') : audio.paused;
    if (idle && jobsInFlight === 0 && !awaitingTts()) {
        endSuppress();
    }
}

/** A new narration request from the user or a new message: allow audio again. */
function onUserNarrateRequest() {
    endSuppress();
}

/** Close the bar and stop all TTS playback, including queued clips. */
function onCloseClick() {
    closeList();
    stopWaiting();
    closing = true;
    try {
        stopTts();
    } finally {
        closing = false;
    }
    startSuppress();
    setVisible(false);
}

//################//
//     Setup      //
//################//

function buildBar() {
    const el = document.createElement('div');
    el.id = 'tts_player_bar';
    el.className = 'tts-pb--hidden tts-pb--empty';
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', 'TTS player');
    el.innerHTML = `
        <div class="tts-pb-list" hidden role="dialog" aria-label="Stored clips">
            <div class="tts-pb-list-title">Stored clips</div>
            <div class="tts-pb-list-body"></div>
        </div>
        <button type="button" class="tts-pb-btn tts-pb-latest">
            <i class="fa-solid fa-comment-dots"></i>
        </button>
        <button type="button" class="tts-pb-btn tts-pb-prev" title="Previous clip" aria-label="Previous clip" disabled>
            <i class="fa-solid fa-backward-step"></i>
        </button>
        <button type="button" class="tts-pb-btn tts-pb-play" disabled>
            <i class="fa-solid fa-play"></i>
        </button>
        <button type="button" class="tts-pb-btn tts-pb-next" title="Next clip" aria-label="Next clip" disabled>
            <i class="fa-solid fa-forward-step"></i>
        </button>
        <span class="tts-pb-time tts-pb-current">0:00</span>
        <input type="range" class="tts-pb-seek" min="0" max="0" step="any" value="0" aria-label="Seek" disabled>
        <span class="tts-pb-time tts-pb-duration">--:--</span>
        <button type="button" class="tts-pb-btn tts-pb-listbtn" title="Stored clips" aria-label="Stored clips" aria-expanded="false">
            <i class="fa-solid fa-list"></i>
        </button>
        <button type="button" class="tts-pb-auto" aria-pressed="false">Auto</button>
        <button type="button" class="tts-pb-btn tts-pb-mute">
            <i class="fa-solid fa-volume-high"></i>
        </button>
        <input type="range" class="tts-pb-volume" min="0" max="1" step="0.01" value="1" aria-label="Volume">
        <button type="button" class="tts-pb-btn tts-pb-close" title="Stop and close" aria-label="Stop and close">
            <i class="fa-solid fa-xmark"></i>
        </button>`;

    ui.list = el.querySelector('.tts-pb-list');
    ui.listBody = el.querySelector('.tts-pb-list-body');
    ui.latest = el.querySelector('.tts-pb-latest');
    ui.latestIcon = ui.latest.querySelector('i');
    ui.prev = el.querySelector('.tts-pb-prev');
    ui.play = el.querySelector('.tts-pb-play');
    ui.playIcon = ui.play.querySelector('i');
    ui.next = el.querySelector('.tts-pb-next');
    ui.current = el.querySelector('.tts-pb-current');
    ui.seek = el.querySelector('.tts-pb-seek');
    ui.duration = el.querySelector('.tts-pb-duration');
    ui.listButton = el.querySelector('.tts-pb-listbtn');
    ui.auto = el.querySelector('.tts-pb-auto');
    ui.mute = el.querySelector('.tts-pb-mute');
    ui.muteIcon = ui.mute.querySelector('i');
    ui.volume = el.querySelector('.tts-pb-volume');
    ui.close = el.querySelector('.tts-pb-close');

    ui.latest.addEventListener('click', onLatestClick);
    ui.prev.addEventListener('click', onPrevClick);
    ui.play.addEventListener('click', onPlayClick);
    ui.next.addEventListener('click', onNextClick);
    ui.seek.addEventListener('input', onSeekInput);
    ui.seek.addEventListener('change', onSeekEnd);
    ui.seek.addEventListener('pointerup', onSeekEnd);
    ui.listButton.addEventListener('click', onListButtonClick);
    ui.auto.addEventListener('click', onAutoClick);
    ui.mute.addEventListener('click', onMuteClick);
    ui.volume.addEventListener('input', onVolumeInput);
    ui.close.addEventListener('click', onCloseClick);

    return el;
}

/** Changes how many clips are kept. */
export function setMaxClips(value) {
    getSettings().maxClips = clampClips(value);
    saveSettings();
    trimLibrary();
    renderList();
    updateNavButtons();
}

function onLoadStart() {
    userPaused = false;
    scrubbing = false;
    const src = audio.getAttribute('src');
    if (!src) {
        // resetTtsPlayback(): the TTS queue was cleared.
        for (const e of library) if (!e.loaded) e.dropped = true;
        unmatchedSrc = null;
        stopWaiting();
        currentSeq = null;
    } else if (hasPlayableClip()) {
        const isOwn = !!ownSrc && src === ownSrc;
        if (!isOwn) {
            // Loaded by the TTS extension: find the stored clip by its audio data.
            stopWaiting();
            currentSeq = matchTtsSrc(src)?.seq ?? null;
        }
        if (suppressed && !isOwn) {
            // Leftover audio from before the bar was closed: stop it, stay hidden.
            userPaused = true;
            audio.pause();
            setTimeout(() => {
                if (suppressed) stopTts();
            }, 0);
            if (src !== ownSrc) ownSrc = null;
            renderList();
            refreshAll();
            return;
        }
        endSuppress();
        clearPending();
        setVisible(true); // a new clip brings a dismissed bar back
    } else {
        currentSeq = null; // silence placeholder
    }
    if (src !== ownSrc) ownSrc = null;
    flushDeferredRevokes();
    renderList();
    refreshAll();
}

function attachToAudio() {
    // Block the built-in TTS from restarting a clip the user paused.
    // An own property on the instance shadows HTMLMediaElement.prototype.play.
    audio.play = function (...args) {
        if (userPaused) {
            return Promise.resolve();
        }
        return HTMLMediaElement.prototype.play.apply(this, args);
    };

    audio.addEventListener('loadstart', onLoadStart);
    for (const type of ['emptied', 'error', 'loadedmetadata']) {
        audio.addEventListener(type, refreshAll);
    }
    audio.addEventListener('durationchange', updateDuration);
    audio.addEventListener('timeupdate', updateTime);
    audio.addEventListener('seeked', updateTime);
    for (const type of ['play', 'playing', 'pause', 'ended']) {
        audio.addEventListener(type, () => {
            updatePlayButton();
            updateTime();
        });
    }
    audio.addEventListener('ended', onEndedChain);
    audio.addEventListener('volumechange', updateVolume);

    // Keep the Auto toggle in sync with the TTS settings checkbox.
    getAutoCheckbox()?.addEventListener('change', () => {
        if (!isAutoOn()) stopWaiting();
        updateAuto();
    });

    // TTS enable/disable toggles the 'tts' class on <body>.
    new MutationObserver(() => {
        updateVisibility();
        updateAuto();
    }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

    buildMenuItem();

    // System/persona messages: built-in narrate button (and the bar's button, which clicks it).
    document.addEventListener('click', onNarrateClickCapture, true);
    window.addEventListener('click', restoreSwap);

    const { eventSource } = ctx();
    const types = ctx().eventTypes ?? ctx().event_types ?? {};
    if (eventSource?.on) {
        // Show the spinner whenever TTS starts generating a clip, including
        // Auto Generation, not only after the bar's narrate button.
        if (types.TTS_JOB_STARTED) {
            eventSource.on(types.TTS_JOB_STARTED, () => {
                jobsInFlight++;
                if (!suppressed) startPending();
            });
        }
        if (types.TTS_JOB_COMPLETE) {
            eventSource.on(types.TTS_JOB_COMPLETE, () => {
                jobsInFlight = Math.max(0, jobsInFlight - 1);
            });
        }
        if (types.TTS_AUDIO_READY) eventSource.on(types.TTS_AUDIO_READY, onTtsAudioReady);
        if (types.TTS_JOB_COMPLETE) eventSource.on(types.TTS_JOB_COMPLETE, clearPending);
        if (types.CHAT_CHANGED) {
            eventSource.on(types.CHAT_CHANGED, () => {
                jobsInFlight = 0;
                endSuppress();
                clearPending();
                clearLibrary();
            });
        }
    }

    // A new message after closing should be narrated as usual.
    for (const type of [types.CHARACTER_MESSAGE_RENDERED, types.USER_MESSAGE_RENDERED]) {
        if (type && eventSource?.makeFirst) eventSource.makeFirst(type, onUserNarrateRequest);
        else if (type && eventSource?.on) eventSource.on(type, onUserNarrateRequest);
    }

    // System/persona messages: Auto Generation. The TTS extension registered its
    // listener before appending #tts_audio, so it exists by now.
    installAutoGenerationSupport();

    document.addEventListener('click', onDocumentClick);

    // Restore this device's volume.
    audio.volume = Math.min(1, Math.max(0, Number(deviceVolume()) || 0));
    audio.muted = !!fw().settings.deviceValue('ttsMuted', false);

    // Other extensions' read-aloud plays through this bar (the framework's full player).
    document.addEventListener('stframework:tts-speak', (event) => {
        generatorSpeak = { ext: displayNameOf(event.detail?.ext), at: Date.now() };
        endSuppress();
    });
    fw().tts.registerPlayer({ name: 'UI Additions: TTS player bar' });

    renderList();
    refreshAll();
}

function waitForElement(id) {
    const existing = document.getElementById(id);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve) => {
        const observer = new MutationObserver(() => {
            const el = document.getElementById(id);
            if (el) {
                observer.disconnect();
                resolve(el);
            }
        });
        observer.observe(document.body, { childList: true, subtree: true });
    });
}

const DISPLAY_NAMES = { UniversalGenerator: 'UniversalGenerator', UIAdditions: 'UI Additions' };
const displayNameOf = (ext) => DISPLAY_NAMES[ext] ?? String(ext ?? 'Read aloud');

let active = false;

/** Whether UI Additions' player bar is running. */
export const isTtsBarActive = () => active;

/** Turns the player bar feature on or off. */
export function setEnabled(on) {
    getSettings().enabled = !!on;
    saveSettings();
    fw().tts.registerPlayer(on && audio ? { name: 'UI Additions: TTS player bar' } : null);
    if (audio) refreshAll();
    document.dispatchEvent(new CustomEvent('uia-tts-bar-changed'));
}

export async function initTtsBar() {
    getSettings();
    active = true;
    bar = buildBar();
    fw().entry.addDockBar({ ext: EXT, id: 'tts-player-bar', priority: 50, element: bar, label: 'TTS player bar' });
    applyScale();

    // The built-in TTS extension appends #tts_audio to <body> at the end of its init.
    const el = await waitForElement('tts_audio');
    if (!(el instanceof HTMLAudioElement)) {
        console.warn('[UI Additions] #tts_audio is not an <audio> element; the TTS player bar is inactive.');
        return;
    }
    audio = el;
    attachToAudio();
    if (!getSettings().enabled) fw().tts.registerPlayer(null);
}
