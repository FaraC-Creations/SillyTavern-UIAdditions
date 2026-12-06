/**
 * Story covers: upload, pick an existing image, or generate one.
 *
 * Generation uses the Extension Framework's picture module and its workbench: the language model writes an image prompt (here from the
 * story's lorebook and recent messages), you can edit or rewrite it, then SillyTavern's Image
 * Generation extension draws it with your settings.
 */

import { ctx, rootSettings, saveSettings, h, icon, toast, makeRoot, showPopup } from './shared.js';
import { EXT, fw } from './fw.js';

const UPLOAD_FOLDER = 'UI Additions covers';

// ---------------------------------------------------------------------------
// Pictures (the framework's picture module)
// ---------------------------------------------------------------------------

const COVER_SUBJECT = 'the cover art for this story: one striking, evocative image that captures its setting, mood and central figures, like a book cover';
const COVER_EXTRA = 'This is cover art for an interactive story. Compose it like a book cover. No title, lettering or text of any kind.';

/** Cover framings: "Cover" adds no framing instruction; the rest are the kit's. */
const COVER_FRAMING = { value: '', label: 'Cover (let the AI choose)' };

/** Prompt and picture left in the generator without using them, per story, until the page reloads. */
const unfinished = new Map();
/** Context choices made in the generator, per story, until the page reloads. */
const chosenContext = new Map();


// ---------------------------------------------------------------------------
// Uploading and picking images
// ---------------------------------------------------------------------------

/** Lets the user pick an image file and saves it to SillyTavern's user images. */
export async function uploadImage() {
    const input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif' });
    const file = await new Promise((resolve) => {
        input.addEventListener('change', () => resolve(input.files?.[0] ?? null), { once: true });
        input.click();
    });
    if (!file) return null;

    const dataUrl = await fw().util.readFileAsDataUrl(file);
    const match = /^data:image\/([a-z0-9.+-]+);base64,(.*)$/i.exec(dataUrl);
    if (!match) throw new Error('That file is not an image.');
    const format = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();

    const response = await fetch('/api/images/upload', {
        method: 'POST',
        headers: ctx().getRequestHeaders(),
        body: JSON.stringify({
            image: match[2],
            format,
            ch_name: UPLOAD_FOLDER,
            filename: `cover_${Date.now()}`,
        }),
    });
    if (!response.ok) throw new Error(`Upload failed (${response.status}).`);
    const data = await response.json();
    if (!data?.path) throw new Error('Upload returned no file path.');
    return data.path;
}

async function postJson(url, body) {
    const response = await fetch(url, { method: 'POST', headers: ctx().getRequestHeaders(), body: JSON.stringify(body ?? {}) });
    if (!response.ok) throw new Error(`${url} failed (${response.status})`);
    return response.json();
}

/** A popup to choose any image already in SillyTavern's user images. */
export async function chooseExistingImage() {
    const { Popup, POPUP_TYPE } = ctx();
    let folders = [];
    try {
        folders = (await postJson('/api/images/folders')).filter((f) => typeof f === 'string');
    } catch (error) {
        console.error('[UI Additions] Could not list image folders', error);
        toast.error('Could not list your images.');
        return null;
    }
    if (!folders.length) {
        toast.info('There are no images in your SillyTavern user images folder yet.');
        return null;
    }
    folders.sort((a, b) => (a === UPLOAD_FOLDER ? -1 : b === UPLOAD_FOLDER ? 1 : a.localeCompare(b)));

    let chosen = null;
    let popup = null;
    const select = h('select', { class: 'text_pole', 'aria-label': 'Image folder' },
        folders.map((f) => h('option', { value: f, text: f })));
    const grid = h('div', { class: 'uia-image-grid', role: 'list' });
    const empty = h('div', { class: 'uia-muted' });

    const load = async () => {
        grid.replaceChildren();
        empty.textContent = 'Loading…';
        try {
            const folder = select.value;
            const files = await postJson('/api/images/list', { folder, sortField: 'date', sortOrder: 'desc' });
            empty.textContent = files.length ? '' : 'No images in this folder.';
            for (const name of files) {
                const url = `user/images/${encodeURIComponent(folder)}/${encodeURIComponent(name)}`;
                grid.append(h('button', {
                    type: 'button', class: 'uia-image-pick', role: 'listitem', title: name,
                    onclick: () => { chosen = url; popup?.complete(ctx().POPUP_RESULT?.AFFIRMATIVE ?? 1); },
                }, h('img', { src: url, alt: name, loading: 'lazy' })));
            }
        } catch (error) {
            console.error('[UI Additions] Could not list images', error);
            empty.textContent = 'Could not load this folder.';
        }
    };
    select.addEventListener('change', load);

    const content = makeRoot('uia-dialog');
    content.append(
        h('h3', { text: 'Choose an image' }),
        h('label', { class: 'uia-field' }, h('span', { text: 'Folder' }), select),
        empty,
        grid);
    popup = new Popup(content, POPUP_TYPE.TEXT, '', { okButton: false, cancelButton: false, wide: true, allowVerticalScrolling: true, leftAlign: true });
    const shown = showPopup(popup, 'choose-image');
    load();
    await shown;
    return chosen;
}

// ---------------------------------------------------------------------------
// Context for the cover prompt
// ---------------------------------------------------------------------------

/** The framework's context panel options for a story (constant entries only, as in UniversalGenerator). */
function contextOptions(spec, values) {
    return fw().context.normalizeContextOptions({
        books: [...spec.books],
        chat: typeof spec.getMessages === 'function' && values.useMessages !== false,
        chatMessages: Number(values.messageCount) || 20,
    });
}

/** The story's messages, read once per generator window. */
function chatSourceFor(spec) {
    if (typeof spec.getMessages !== 'function') return null;
    let loaded = null;
    return {
        label: spec.messagesLabel || 'The story\'s recent messages',
        messages: () => {
            loaded ??= spec.getMessages().catch((error) => { loaded = null; throw error; });
            return loaded;
        },
    };
}

/** Room for context in the describer's request: the framework's budget, less the rest of that request. */
async function contextBudget(spec, subject) {
    const kit = fw().picture;
    const rest = kit.buildDescriptionMessages({ subject, context: (spec.heading ?? []).filter(Boolean).join('\n'), extra: COVER_EXTRA })
        .map((m) => m.content).join('\n');
    // 1000: the response length the describer asks for (the user's own setting wins if larger).
    return fw().tokens.contextBudget(1000, { ext: EXT, overhead: await fw().tokens.countTokens(rest) });
}

async function contextSectionsFor(options, chatSource) {
    return fw().context.contextSections(options, { related: false, chatSource });
}

/** The context text for the describer: the story's title lines, then what the panel chose. */
async function buildContext(spec, options, chatSource, subject) {
    let rendered = { text: '' };
    try {
        rendered = fw().context.renderContext(await contextSectionsFor(options, chatSource), await contextBudget(spec, subject));
    } catch (error) {
        console.warn('[UI Additions] Could not build the cover context', error);
        toast.warning(`Some context couldn't be read: ${error?.message || error}`);
    }
    return [...(spec.heading ?? []).filter(Boolean), rendered.text].filter(Boolean).join('\n\n');
}

// ---------------------------------------------------------------------------
// Generating a cover: the picture workbench in a popup
// ---------------------------------------------------------------------------

/**
 * @param {{ title: string, workKey: string, context: { heading?: string[], books: string[], getMessages: (() => Promise<{ name: string, text: string }[]>)|null, messagesLabel?: string } }} opts
 *   getMessages: what the context panel's message slider reads (the story's messages, or a
 *   lorebook draft's entries under messagesLabel).
 * @returns {Promise<string|null>} The picture's URL if the user chose "Use as cover".
 */
export async function generateCover({ title, workKey, context: spec }) {
    const kit = fw().picture;

    const c = ctx();
    const values = rootSettings().coverGen;
    const save = () => saveSettings();
    const optionsSupported = kit.imageOptionsSupported();
    let result = null;
    let popup = null;

    // What goes into the prompt: defaults are the story's lorebook and (if saved so) its messages.
    const choice = chosenContext.get(workKey) ?? contextOptions(spec, values);
    chosenContext.set(workKey, choice);
    const chatSource = chatSourceFor(spec);

    const selectFor = (key, choices, label, onSelect) => {
        const node = h('select', { class: 'text_pole', 'aria-label': label },
            choices.map((ch) => h('option', { value: ch.value, text: ch.label })));
        node.value = choices.some((ch) => ch.value === values[key]) ? values[key] : choices[0].value;
        node.addEventListener('change', () => { values[key] = node.value; save(); onSelect?.(); });
        return h('label', { class: 'uia-field' }, h('span', { text: label }), node);
    };
    const numberFor = (key, label, attrs) => {
        const node = h('input', { type: 'number', class: 'text_pole', placeholder: 'Image Generation setting', ...attrs });
        node.value = values[key] ?? '';
        node.addEventListener('input', () => { values[key] = node.value; save(); });
        return h('label', { class: 'uia-field' }, h('span', { text: label }), node);
    };

    const subject = h('input', {
        type: 'text', class: 'text_pole', placeholder: 'Optional, e.g. "the lighthouse at night"',
        'aria-label': 'What the cover should show',
    });

    // --- Context: the framework's panel, as in UniversalGenerator
    const contextPanel = fw().context.contextPanel({
        ext: EXT,
        options: choice,
        related: false,
        chatSource,
        onChange: () => {
            if (chatSource) {
                values.useMessages = Boolean(choice.chat);
                values.messageCount = choice.chatMessages;
                save();
            }
        },
        estimate: async () => {
            const budget = await contextBudget(spec, subject.value.trim() || COVER_SUBJECT);
            const rendered = fw().context.renderContext(await contextSectionsFor(choice, chatSource), budget);
            return { tokens: await fw().tokens.countTokens(rendered.text), budget, note: fw().context.describeTrimmed(rendered.trimmed) };
        },
    });

    // A saved style or framing the picture module no longer has goes back to the default.
    const known = (key, choices, fallback) => {
        if (!choices.some((ch) => ch.value === values[key])) values[key] = fallback;
    };
    known('art', kit.ART_STYLES, 'none');
    known('format', kit.FORMAT_CHOICES, 'natural');
    known('filter', kit.FILTERS, 'none');
    known('framing', [COVER_FRAMING, ...kit.FRAMING_CHOICES], '');
    known('aspect', kit.ASPECT_CHOICES, '2:3');

    /** Sends the kit's requests through the framework (UI Additions' connection and reasoning settings). */
    const sendRequest = (messages, io = {}) => fw().generation.sendText(messages, {
        ext: EXT, label: 'Cover prompt', responseLength: io.responseLength ?? 600, signal: io.signal, onUpdate: io.onUpdate, onReasoning: io.onReasoning,
    });

    const workbench = kit.createWorkbench({
        idPrefix: 'uia-cover',
        ext: EXT,
        // Both of the kit's requests, streamed when the connection streams.
        send: sendRequest,
        // Stage 1: the kit's describer, with the context chosen here (built when Generate is pressed).
        describe: async ({ onUpdate, onReasoning, signal }) => kit.describeImage({
            subject: subject.value.trim() || COVER_SUBJECT,
            context: await buildContext(spec, choice, chatSource, subject.value.trim() || COVER_SUBJECT),
            framing: values.framing,
            words: '',
            extra: COVER_EXTRA,
            send: sendRequest,
            onUpdate, onReasoning, signal,
        }),
        // Stage 2: the description becomes the prompt.
        convertOptions: () => ({ format: values.format, filter: values.filter || 'none', framing: values.framing, words: '' }),
        // The art style line, added when drawing.
        styleOptions: () => ({ format: values.format, style: values.art || 'none' }),
        drawArgs: () => kit.imageArgs({
            aspect: values.aspect, framing: values.framing, steps: values.steps, cfg: values.cfg, seed: values.seed,
        }),
        postLabel: 'Use as cover',
        postIcon: 'fa-check',
        onPost: async ({ url }) => {
            // The picture becomes the cover; the prompt isn't stored.
            result = url;
            unfinished.delete(workKey);
            popup.complete(c.POPUP_RESULT?.AFFIRMATIVE ?? 1);
        },
        initial: unfinished.get(workKey),
        onChange: (work) => {
            if (work.prompt || work.description || work.url) unfinished.set(workKey, work);
            else unfinished.delete(workKey);
        },
        drawnMessage: () => 'Done. Use it as the cover, or edit the prompt and draw again.',
    });

    const content = makeRoot('uia-dialog uia-cover-gen');
    content.append(
        h('h3', { class: 'uia-gen-title' }, icon('fa-wand-magic-sparkles'), ` Generate a cover: ${title}`),
        kit.imageGenerationAvailable()
            ? h('p', { class: 'uia-muted', text: 'Uses your Image Generation settings (source, model, style and negative prompt).' })
            : h('p', { class: 'uia-warning', text: 'SillyTavern\'s Image Generation extension isn\'t enabled, so the cover can\'t be drawn. To set it up: Extensions → Image Generation → choose a source. You can still write a prompt here and copy it.' }),
        h('label', { class: 'uia-field' }, h('span', { text: 'What the cover should show' }), subject),
        h('div', { class: 'uia-field-row' },
            selectFor('framing', [COVER_FRAMING, ...kit.FRAMING_CHOICES], 'Framing'),
            selectFor('filter', kit.FILTERS, 'Filter'),
            selectFor('format', kit.FORMAT_CHOICES, 'Prompt format', () => workbench.refresh?.()),
            selectFor('art', kit.ART_STYLES, 'Art style', () => workbench.refresh?.())),
        contextPanel.element,
        optionsSupported ? h('details', { class: 'uia-more' },
            h('summary', { text: 'Image settings' }),
            h('div', { class: 'uia-field-row' },
                selectFor('aspect', kit.ASPECT_CHOICES, 'Aspect ratio'),
                numberFor('steps', 'Steps', { min: 1, max: 150, step: 1 }),
                numberFor('cfg', 'CFG scale', { min: 0, max: 30, step: 0.5 }),
                numberFor('seed', 'Seed', { min: -1, max: 4294967295, step: 1 }))) : null,
        workbench.element);

    popup = new c.Popup(content, c.POPUP_TYPE.TEXT, '', {
        okButton: false, cancelButton: false, wide: true, allowVerticalScrolling: true, leftAlign: true,
        onClosing: () => { workbench.stop?.(); return true; },
    });
    await showPopup(popup, 'cover-generate');
    return result;
}

// ---------------------------------------------------------------------------
// The cover dialog
// ---------------------------------------------------------------------------

/**
 * Shows the current cover with ways to change it.
 * @param {object} opts
 * @param {string} opts.title Heading, e.g. 'Cover for "The Lighthouse"'.
 * @param {string|null} opts.current Current own cover URL, or null.
 * @param {string|null} opts.inherited What shows without an own cover (lorebook cover), for the note.
 * @param {string} opts.clearLabel Label for removing the own cover.
 * @param {string} opts.storyTitle Used in the generator.
 * @param {{ heading?: string[], books: string[], getMessages: (() => Promise<{ name: string, text: string }[]>)|null }} opts.context
 *   Default context for the generator: the story's lorebook(s), and how to read its messages.
 * @param {string} [opts.workKey] Keeps an unused prompt, picture and context choice for this story.
 * @returns {Promise<{ url: string|null }|null>} New cover (url null = removed), or null if unchanged.
 */
export async function editCover(opts) {
    const c = ctx();
    let outcome = null;
    let popup = null;
    const finish = (url) => {
        outcome = { url };
        popup?.complete(c.POPUP_RESULT?.AFFIRMATIVE ?? 1);
    };
    const guard = (fn) => async () => {
        try {
            const url = await fn();
            if (url) finish(url);
        } catch (error) {
            console.error('[UI Additions] Cover change failed', error);
            toast.error(String(error?.message || error));
        }
    };

    const preview = opts.current
        ? h('img', { class: 'uia-cover-current', src: opts.current, alt: 'Current cover' })
        : h('div', { class: 'uia-muted', text: opts.inherited ? 'No own cover: this story uses its lorebook\'s cover.' : 'No cover yet.' });

    const content = makeRoot('uia-dialog uia-cover-dialog');
    content.append(
        h('h3', { text: opts.title }),
        preview,
        h('div', { class: 'uia-button-row' },
            h('button', { type: 'button', class: 'menu_button menu_button_icon', onclick: guard(uploadImage) }, icon('fa-upload'), h('span', { text: 'Upload image' })),
            h('button', { type: 'button', class: 'menu_button menu_button_icon', onclick: guard(chooseExistingImage) }, icon('fa-images'), h('span', { text: 'Choose existing' })),
            h('button', {
                type: 'button', class: 'menu_button menu_button_icon',
                onclick: guard(() => generateCover({ title: opts.storyTitle, workKey: opts.workKey ?? opts.storyTitle, context: opts.context })),
            }, icon('fa-wand-magic-sparkles'), h('span', { text: 'Generate' })),
            opts.current ? h('button', {
                type: 'button', class: 'menu_button menu_button_icon uia-danger', onclick: () => finish(null),
            }, icon('fa-trash-can'), h('span', { text: opts.clearLabel })) : null));

    popup = new c.Popup(content, c.POPUP_TYPE.TEXT, '', { okButton: false, cancelButton: false, allowVerticalScrolling: true, leftAlign: true });
    await showPopup(popup, 'cover');
    return outcome;
}
