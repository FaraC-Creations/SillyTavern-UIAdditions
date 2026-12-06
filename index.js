/**
 * UI Additions — additions to SillyTavern's interface:
 *  - Story home page (replaces the welcome page)
 *  - Character list tweaks and a pop-up character editor
 *  - Wand menu tabs (Core / Extensions)
 *  - Separate Continue (continue in a new message, last speaker only)
 *  - Click Away to Save Edits (with keep-your-place scrolling)
 *  - TTS player bar (above the chat input)
 *  - Floating panels: group turn order, always-active lorebook entries
 *
 * Built on the Extension Framework (SillyTavern-Framework), which it needs to run.
 */

import { loadFramework } from './loader.js';
import { EXT, FRAMEWORK_MAJOR, setFramework, fw } from './fw.js';
import { ctx, rootSettings, panelSettings, saveSettings, SCALE_MIN, SCALE_MAX, getScale, setScale, resetPanel, toast } from './shared.js';
import { initGroupPanel, renderGroupPanel, setGroupVisibilityListener } from './group-panel.js';
import { initLorePanel, renderLorePanel, setLoreVisibilityListener, loreAvailable } from './lore-panel.js';
import { initHome, renderHome, reloadHome, homeScale, lorebookCover, setBookCover } from './home.js';
import { initSidebar, applySidebar } from './sidebar.js';
import { initCharacterEditor } from './character-editor.js';
import { initWandTabs, applyWandTabs } from './wand-tabs.js';
import { initSeparateContinue, applySepContinueButtons, sepSettings } from './separate-continue.js';
import { initClickAway, clickAwaySettings, isStClickToEditOff } from './click-away.js';
import * as ttsBar from './tts-bar.js';
import { initPersonaList, applyPersonaList } from './persona-list.js';
import { initWorldCover } from './world-cover.js';
import { generateCover, uploadImage, chooseExistingImage } from './cover-art.js';
import { applyAnswerNowButton } from './answer-now.js';

const PANELS = {
    group: {
        label: 'Group turn order',
        icon: 'fa-list-ol',
        render: renderGroupPanel,
        whenHidden: () => (ctx().groupId ? '' : 'The group panel appears when a group chat is open.'),
    },
    lore: {
        label: 'Lorebook entries',
        icon: 'fa-book-atlas',
        render: renderLorePanel,
        whenHidden: () => {
            if (loreAvailable()) return '';
            return ctx().getCurrentChatId?.()
                ? 'None of this chat\'s lorebooks has always-active entries.'
                : 'The lorebook panel appears in chats whose lorebooks have always-active entries.';
        },
    },
};

function setVisible(key, visible) {
    panelSettings(key).visible = visible;
    saveSettings();
    syncSettingsUi();
    PANELS[key].render();
}

function addMenuButtons() {
    for (const [key, panel] of Object.entries(PANELS)) {
        const id = `uia_menu_${key}`;
        if (document.getElementById(id)) continue;
        const item = fw().entry.addWandItem({
            id,
            label: panel.label,
            icon: panel.icon,
            onClick: () => {
                const visible = !panelSettings(key).visible;
                setVisible(key, visible);
                const note = visible ? panel.whenHidden() : '';
                if (note) toast.info(note);
            },
        });
        if (item) item.title = `Show or hide the ${panel.label.toLowerCase()} panel`;
    }
}

/* -------------------------------------------------------------- settings drawer -- */

function sizeRow(cls, label) {
    return `
        <label class="uia-scale-label">
            <span>${label}</span>
            <span><span class="uia-scale-value">100</span>%</span>
        </label>
        <input type="range" class="${cls}" min="${SCALE_MIN}" max="${SCALE_MAX}" step="5" aria-label="${label}">`;
}

function panelSection(key) {
    const panel = PANELS[key];
    return `
        <div class="uia-section" data-key="${key}">
            <h4 class="uia-section-title"><i class="fa-solid ${panel.icon}"></i> ${panel.label}</h4>
            <label class="checkbox_label">
                <input type="checkbox" class="uia-visible">
                <span>Show the panel</span>
            </label>
            ${sizeRow('uia-scale', 'Panel size')}
            <div class="flex-container">
                <div class="menu_button uia-reset-scale">Reset size</div>
                <div class="menu_button uia-reset-position">Reset position</div>
            </div>
        </div>`;
}

function homeSection() {
    return `
        <div class="uia-section" data-key="home">
            <h4 class="uia-section-title"><i class="fa-solid fa-book-bookmark"></i> Story home page</h4>
            <label class="checkbox_label">
                <input type="checkbox" class="uia-home-enabled">
                <span>Replace the welcome page</span>
            </label>
            <label class="uia-scale-label" for="uia_home_max"><span>Chats to load</span></label>
            <input type="number" id="uia_home_max" class="text_pole uia-home-max" min="10" max="1000" step="10">
            ${sizeRow('uia-home-scale', 'Card size')}
            <div class="flex-container">
                <div class="menu_button uia-home-reset-scale">Reset size</div>
            </div>
        </div>`;
}

function sidebarSection() {
    return `
        <div class="uia-section" data-key="sidebar">
            <h4 class="uia-section-title"><i class="fa-solid fa-address-book"></i> Character list</h4>
            <label class="checkbox_label"><input type="checkbox" class="uia-sb-hide-groups"><span>Hide groups</span></label>
            <label class="checkbox_label"><input type="checkbox" class="uia-sb-popup"><span>Clicking a character opens the pop-up editor (instead of their latest chat)</span></label>
            <label class="checkbox_label"><input type="checkbox" class="uia-sb-paging"><span>Use pages (try this if a very long list gets slow)</span></label>
        </div>`;
}

function personaSection() {
    return `
        <div class="uia-section" data-key="personas">
            <h4 class="uia-section-title"><i class="fa-solid fa-id-badge"></i> Persona list</h4>
            <label class="checkbox_label"><input type="checkbox" class="uia-pl-paging"><span>Use pages (off: one scrolling list)</span></label>
            <label class="checkbox_label"><input type="checkbox" class="uia-pl-popup"><span>Pop-up mode (for phones and small screens): click once to select a persona, again to open its details in a pop-up</span></label>
        </div>`;
}

function answerNowSection() {
    return `
        <div class="uia-section" data-key="answernow">
            <h4 class="uia-section-title"><i class="fa-solid fa-forward-fast"></i> Answer now</h4>
            <label class="checkbox_label"><input type="checkbox" class="uia-an-input"><span>Answer now button on the input bar (shows only while the AI is thinking)</span></label>
            <small class="uia-muted">Stops the AI's reasoning and asks for the answer from it right away. Always in the wand menu's Extensions tab.</small>
        </div>`;
}

function wandSection() {
    return `
        <div class="uia-section" data-key="wand">
            <h4 class="uia-section-title"><i class="fa-solid fa-wand-magic-sparkles"></i> Wand menu</h4>
            <label class="checkbox_label"><input type="checkbox" class="uia-wand-enabled"><span>Split the wand menu into Core and Extensions tabs</span></label>
        </div>`;
}

function sepContinueSection() {
    return `
        <div class="uia-section" data-key="sepcontinue">
            <h4 class="uia-section-title"><i class="fa-solid fa-angles-right"></i> Separate Continue</h4>
            <small class="uia-muted">Continue in a new message: whoever spoke last writes again. Also <code>/sepcontinue</code>.</small>
            <label class="checkbox_label"><input type="checkbox" class="uia-sc-menu"><span>Show in the wand menu</span></label>
            <label class="checkbox_label"><input type="checkbox" class="uia-sc-bar"><span>Show a button in the input bar (right of the wand)</span></label>
            <label class="uia-scale-label" for="uia_sc_prompt"><span>Prompt text (for character continues)</span></label>
            <input id="uia_sc_prompt" class="text_pole uia-sc-prompt" type="text" placeholder="[continue]">
            <label class="uia-scale-label" for="uia_sc_role"><span>Prompt role</span></label>
            <select id="uia_sc_role" class="text_pole uia-sc-role">
                <option value="system">System</option>
                <option value="user">User</option>
                <option value="assistant">Assistant</option>
            </select>
        </div>`;
}

function clickAwaySection() {
    return `
        <div class="uia-section" data-key="clickaway">
            <h4 class="uia-section-title"><i class="fa-solid fa-arrow-pointer"></i> Click Away to Save Edits</h4>
            <label class="checkbox_label"><input type="checkbox" class="uia-ca-enabled"><span>Save and close message edits when clicking away from the edit box</span></label>
            <label class="checkbox_label"><input type="checkbox" class="uia-ca-cursor"><span>Click to Edit: put the cursor where I click</span></label>
            <small class="uia-warning uia-ca-cte-warning" hidden>SillyTavern's own Click to Edit option (User Settings) is off, so this has no effect.</small>
            <label class="checkbox_label"><input type="checkbox" class="uia-ca-keep"><span>Keep my place when an edit closes</span></label>
        </div>`;
}

function ttsSection() {
    return `
        <div class="uia-section" data-key="tts">
            <h4 class="uia-section-title"><i class="fa-solid fa-volume-high"></i> TTS player bar</h4>
            <label class="checkbox_label"><input type="checkbox" class="uia-tts-enabled"><span>Player bar above the chat input</span></label>
            <label class="checkbox_label"><input type="checkbox" class="uia-tts-visible"><span>Show it now (it also comes back by itself when a clip starts)</span></label>
            ${sizeRow('uia-tts-scale', 'Bar size')}
            <label class="uia-scale-label" for="uia_tts_clips"><span>Clips to keep</span></label>
            <input id="uia_tts_clips" type="number" class="text_pole uia-tts-clips" min="${ttsBar.CLIPS_MIN}" max="${ttsBar.CLIPS_MAX}" step="1">
            <small class="uia-muted">Hidden while SillyTavern's TTS extension is off. System messages and speakers missing from the voice map use the <b>[Default Voice]</b> entry.</small>
        </div>`;
}

function bindSections($drawer) {
    const on = (event, selector, fn) => $drawer.on(event, selector, function (e) { fn.call(this, e); });
    // Separate Continue
    on('input', '.uia-sc-menu', function () { sepSettings().showInExtensionsMenu = $(this).prop('checked'); saveSettings(); applySepContinueButtons(); });
    on('input', '.uia-sc-bar', function () { sepSettings().showInInputBar = $(this).prop('checked'); saveSettings(); applySepContinueButtons(); });
    on('input', '.uia-sc-prompt', function () { sepSettings().promptText = String($(this).val()); saveSettings(); });
    on('change', '.uia-sc-role', function () { sepSettings().promptRole = String($(this).val()); saveSettings(); });
    // Click Away
    on('input', '.uia-ca-enabled', function () { clickAwaySettings().enabled = $(this).prop('checked'); saveSettings(); });
    on('input', '.uia-ca-cursor', function () { clickAwaySettings().cursorAtClick = $(this).prop('checked'); saveSettings(); syncSettingsUi(); });
    on('input', '.uia-ca-keep', function () { clickAwaySettings().keepPlace = $(this).prop('checked'); saveSettings(); });
    $(document).on('change', '#click_to_edit, [data-setting="click_to_edit"]', () => setTimeout(syncSettingsUi, 0));
    // Wand menu
    on('input', '.uia-wand-enabled', function () { rootSettings().wand.enabled = $(this).prop('checked'); saveSettings(); applyWandTabs(); });
    // Character list
    for (const [selector, key] of [['.uia-sb-hide-groups', 'hideGroups'], ['.uia-sb-popup', 'popupEditor'], ['.uia-sb-paging', 'paging']]) {
        on('input', selector, function () { rootSettings().sidebar[key] = $(this).prop('checked'); saveSettings(); applySidebar(); });
    }
    // Persona list
    for (const [selector, key] of [['.uia-pl-paging', 'personaPaging'], ['.uia-pl-popup', 'personaPopup']]) {
        on('input', selector, function () { rootSettings().sidebar[key] = $(this).prop('checked'); saveSettings(); applyPersonaList(); });
    }
    // Answer now
    on('input', '.uia-an-input', function () { rootSettings().answerNow.inputBar = $(this).prop('checked'); saveSettings(); applyAnswerNowButton(); });
    // Story home page
    on('input', '.uia-home-enabled', function () { rootSettings().home.enabled = $(this).prop('checked'); saveSettings(); renderHome(); });
    on('change', '.uia-home-max', function () {
        const value = Math.min(1000, Math.max(10, Math.round(Number($(this).val()) || 100)));
        rootSettings().home.maxChats = value;
        $(this).val(String(value));
        saveSettings();
        reloadHome();
    });
    on('input', '.uia-home-scale', function () {
        setScale('home', $(this).val());
        $(this).closest('.uia-section').find('.uia-scale-value').text(String(homeScale()));
        renderHome();
    });
    on('click', '.uia-home-reset-scale', () => { setScale('home', 100); syncSettingsUi(); renderHome(); });
    // TTS player bar
    on('input', '.uia-tts-enabled', function () { ttsBar.setEnabled($(this).prop('checked')); syncSettingsUi(); });
    on('input', '.uia-tts-visible', function () { ttsBar.setVisible($(this).prop('checked')); });
    on('input', '.uia-tts-scale', function () {
        setScale('ttsBar', $(this).val());
        $(this).closest('.uia-section').find('.uia-scale-value').text(String(getScale('ttsBar')));
        ttsBar.applyScale();
    });
    on('change', '.uia-tts-clips', function () {
        ttsBar.setMaxClips($(this).val());
        $(this).val(String(ttsBar.getSettings().maxClips));
    });
    document.addEventListener('uia-tts-bar-changed', () => syncSettingsUi());
    // Floating panels
    on('input', '.uia-visible', function () { setVisible($(this).closest('.uia-section').attr('data-key'), $(this).prop('checked')); });
    on('input', '.uia-scale', function () {
        const key = $(this).closest('.uia-section').attr('data-key');
        setScale(key, $(this).val());
        $(this).closest('.uia-section').find('.uia-scale-value').text(String(getScale(key)));
        PANELS[key].render();
    });
    on('click', '.uia-reset-scale', function () {
        const key = $(this).closest('.uia-section').attr('data-key');
        setScale(key, 100);
        syncSettingsUi();
        PANELS[key].render();
    });
    on('click', '.uia-reset-position', function () {
        const key = $(this).closest('.uia-section').attr('data-key');
        resetPanel(key);
        PANELS[key].render();
    });
}

function addSettingsDrawer() {
    if (document.getElementById('uia_settings')) return;
    const column = fw().settings.settingsColumn();
    if (!column) return;
    const { drawer, content } = fw().settings.drawer('uia_settings', 'UI Additions');
    drawer.classList.add('uia-settings');
    // Interface size of UI Additions' pop-up windows, and the connection and reasoning used for cover prompts (D19).
    content.append(fw().settings.overrideControls(EXT, ['scale', 'profileId']));
    content.append(fw().settings.reasoningControls?.(EXT) ?? fw().settings.overrideControls(EXT, ['reasoningMode']));
    $(content).append(homeSection(), sidebarSection(), personaSection(), answerNowSection(), wandSection(), sepContinueSection(), clickAwaySection(), ttsSection(), panelSection('group'), panelSection('lore'));
    column.append(drawer);
    bindSections($(drawer));
    syncSettingsUi();
}

function syncSettingsUi() {
    const $root = $('#uia_settings');
    if (!$root.length) return;
    const sc = sepSettings();
    const $sc = $root.find('.uia-section[data-key="sepcontinue"]');
    $sc.find('.uia-sc-menu').prop('checked', Boolean(sc.showInExtensionsMenu));
    $sc.find('.uia-sc-bar').prop('checked', Boolean(sc.showInInputBar));
    if (!$sc.find('.uia-sc-prompt').is(':focus')) $sc.find('.uia-sc-prompt').val(sc.promptText);
    $sc.find('.uia-sc-role').val(sc.promptRole);

    const ca = clickAwaySettings();
    const $ca = $root.find('.uia-section[data-key="clickaway"]');
    $ca.find('.uia-ca-enabled').prop('checked', Boolean(ca.enabled));
    $ca.find('.uia-ca-cursor').prop('checked', Boolean(ca.cursorAtClick));
    $ca.find('.uia-ca-keep').prop('checked', Boolean(ca.keepPlace));
    $ca.find('.uia-ca-cte-warning').prop('hidden', !(ca.cursorAtClick && isStClickToEditOff()));

    $root.find('.uia-wand-enabled').prop('checked', Boolean(rootSettings().wand.enabled));

    const sb = rootSettings().sidebar;
    const $sb = $root.find('.uia-section[data-key="sidebar"]');
    $sb.find('.uia-sb-hide-groups').prop('checked', Boolean(sb.hideGroups));
    $sb.find('.uia-sb-popup').prop('checked', Boolean(sb.popupEditor));
    $sb.find('.uia-sb-paging').prop('checked', Boolean(sb.paging));
    const $pl = $root.find('.uia-section[data-key="personas"]');
    $pl.find('.uia-pl-paging').prop('checked', Boolean(sb.personaPaging));
    $pl.find('.uia-pl-popup').prop('checked', Boolean(sb.personaPopup));
    const $an = $root.find('.uia-section[data-key="answernow"]');
    $an.find('.uia-an-input').prop('checked', rootSettings().answerNow.inputBar !== false);

    const home = rootSettings().home;
    const $home = $root.find('.uia-section[data-key="home"]');
    $home.find('.uia-home-enabled').prop('checked', Boolean(home.enabled));
    $home.find('.uia-home-max').val(String(home.maxChats));
    $home.find('.uia-home-scale').val(String(homeScale()));
    $home.find('.uia-scale-value').text(String(homeScale()));

    const tts = ttsBar.getSettings();
    const ttsActive = ttsBar.isTtsBarActive();
    const $tts = $root.find('.uia-section[data-key="tts"]');
    $tts.find('input').prop('disabled', !ttsActive);
    $tts.find('.uia-tts-visible').prop('disabled', !ttsActive || !tts.enabled);
    $tts.find('.uia-tts-enabled').prop('checked', Boolean(tts.enabled));
    $tts.find('.uia-tts-visible').prop('checked', Boolean(tts.visible));
    $tts.find('.uia-tts-scale').val(String(getScale('ttsBar')));
    $tts.find('.uia-scale-value').text(String(getScale('ttsBar')));
    if (!$tts.find('.uia-tts-clips').is(':focus')) $tts.find('.uia-tts-clips').val(String(tts.maxClips));

    for (const key of Object.keys(PANELS)) {
        const $section = $root.find(`.uia-section[data-key="${key}"]`);
        $section.find('.uia-visible').prop('checked', Boolean(panelSettings(key).visible));
        $section.find('.uia-scale').val(String(getScale(key)));
        $section.find('.uia-scale-value').text(String(getScale(key)));
    }
}

/* --------------------------------------------------------------------- start -- */

function init() {
    fw().register(EXT, { displayName: 'UI Additions' });
    rootSettings();
    addMenuButtons();
    setGroupVisibilityListener(syncSettingsUi);
    setLoreVisibilityListener(syncSettingsUi);
    initGroupPanel();
    initLorePanel();
    initHome();
    initCharacterEditor();
    initSidebar();
    initPersonaList();
    initWorldCover();
    // Lorebook covers for other extensions (UniversalGenerator's lorebook generator).
    fw().services.provide('lorebookCovers', {
        get: lorebookCover,
        set: setBookCover,
        upload: uploadImage,
        chooseExisting: chooseExistingImage,
        /** Opens the cover generator; resolves to the picture's URL, or null. */
        generate: ({ title, workKey, heading = [], books = [], messages = null, messagesLabel = '' } = {}) => generateCover({
            title, workKey: workKey || `book:${title}`,
            context: { heading, books, getMessages: typeof messages === 'function' ? messages : null, messagesLabel },
        }),
    }, { ext: EXT });
    initWandTabs();
    initSeparateContinue();
    initClickAway();
    addSettingsDrawer();
    applyAnswerNowButton();
    ttsBar.initTtsBar().then(syncSettingsUi).catch((error) => console.error('[UI Additions] TTS player bar failed to start', error));
    syncSettingsUi();

    let resizeTimer = null;
    $(window).on('resize', () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
            for (const panel of Object.values(PANELS)) panel.render();
        }, 100);
    });
}

/** Without the framework, UI Additions doesn't start (decision D3) and says why. */
function showMissingFramework(message) {
    console.error('[UI Additions]', message);
    globalThis.toastr?.error?.(message, 'UI Additions', { timeOut: 15000 });
    const column = document.getElementById('extensions_settings') ?? document.getElementById('extensions_settings2');
    if (!column || document.getElementById('uia_settings')) return;
    const box = document.createElement('div');
    box.id = 'uia_settings';
    box.innerHTML = '<div class="inline-drawer"><div class="inline-drawer-toggle inline-drawer-header"><b>UI Additions</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div><div class="inline-drawer-content"><p></p></div></div>';
    box.querySelector('p').textContent = message;
    column.append(box);
}

jQuery(async () => {
    try {
        setFramework(await loadFramework({ major: FRAMEWORK_MAJOR }));
    } catch (error) {
        showMissingFramework(error.message);
        return;
    }
    try {
        init();
    } catch (error) {
        console.error('[UI Additions] Failed to initialize', error);
    }
});
