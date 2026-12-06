/**
 * Lorebook cover art in SillyTavern's World Info editor.
 *
 * Next to the lorebook's buttons (export, rename, duplicate, delete): an image button that shows,
 * sets, generates or removes the selected lorebook's cover art (the same window as the story home
 * page's lorebook covers). A lorebook's cover art is the image the story home page shows for every
 * story using that lorebook (as the chat's lorebook, or a character's), unless a story has its own.
 *
 * The button reads the selected lorebook only when clicked, so nothing here runs while you work.
 */

import { ctx, h, icon, toast } from './shared.js';
import { editBookCover } from './home.js';

const BUTTON_ID = 'uia_world_cover_button';

/** The lorebook selected in the World Info editor ('' when none). */
function selectedBook() {
    const select = document.getElementById('world_editor_select');
    if (!select || select.value === '' || select.selectedIndex < 0) return '';
    const option = select.options[select.selectedIndex];
    if (!option || option.value === '') return '';
    return String(option.textContent ?? '').trim();
}

function mount() {
    if (document.getElementById(BUTTON_ID)) return true;
    const anchor = document.getElementById('world_popup_delete');
    if (!anchor?.parentElement) return false;
    const button = h('div', {
        id: BUTTON_ID, class: 'menu_button uia-world-cover-btn', role: 'button', tabindex: '0',
        title: 'Cover art for this lorebook: view, set, generate or remove it (used for its stories on the home page)',
    }, icon('fa-image'));
    const open = () => {
        const book = selectedBook();
        if (book) void editBookCover(book);
        else toast.info('Choose a lorebook first.');
    };
    button.addEventListener('click', open);
    button.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    anchor.after(button);
    return true;
}

export function initWorldCover() {
    if (mount()) return;
    const { eventSource, eventTypes } = ctx();
    if (eventTypes.APP_READY) eventSource.on(eventTypes.APP_READY, mount);
}
