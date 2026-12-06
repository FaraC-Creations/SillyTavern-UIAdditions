/**
 * The Extension Framework, once loaded (index.js loads it before anything else runs).
 */
export const EXT = 'UIAdditions';
export const FRAMEWORK_MAJOR = 2;

let framework = null;

export function setFramework(fw) {
    framework = fw;
}

/** The framework. Throws if used before index.js loaded it. */
export function fw() {
    if (!framework) throw new Error('UI Additions: the Extension Framework is not loaded yet.');
    return framework;
}

/**
 * The framework's Answer now button: shown only while the AI is thinking.
 * @param {{ className?: string, iconOnly?: boolean }} [o]
 */
export const answerNowButton = (o) => fw().dom.answerNowButton(o);
