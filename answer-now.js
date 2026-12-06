/**
 * Answer now on the input bar: a button right of the wand that shows
 * only while the AI is thinking (a chat reply or an extension's request) and stops the thinking,
 * asking for the answer from it right away. On by default; Extensions → UI Additions → Answer now.
 * The same action is always in the wand menu's Extensions tab (the framework adds it).
 */

import { rootSettings } from './shared.js';
import { EXT, fw } from './fw.js';

let removeButton = null;

/** Adds or removes the input-bar button to match the setting. */
export function applyAnswerNowButton() {
    const on = rootSettings().answerNow.inputBar !== false;
    if (on && !removeButton) {
        removeButton = fw().entry.addInputButton({ ext: EXT, id: 'uia-answer-now', priority: 30, element: fw().entry.answerNowInputButton(), label: 'Answer now' });
    } else if (!on && removeButton) {
        removeButton();
        removeButton = null;
    }
}

