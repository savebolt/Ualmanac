/**
 * One reset for everything the app remembers about *where you were*.
 *
 * Page filters (uiState), expanded course sections (courseMemory) and the
 * back/forward stack (nav) all describe the same thing: the state of the
 * previous session. Logging out or pressing "Reset page memory" must clear all
 * three, otherwise the next account inherits the previous one's filters.
 *
 * Settings are deliberately untouched: theme, skin, hotkeys and auto-refresh
 * belong to the device, not to the account. See `Architecture/Page memory.md`.
 */

import { nav } from "./nav.svelte";
import { clearCourseMemory } from "./courseMemory";
import { clearUiState, removeUi } from "./uiState";

/** Keys older builds wrote; the current contract no longer reads them. */
const RETIRED_UI_KEYS = ["grades.expanded", "grades.openUngraded"];

export function clearPageMemory(): void {
  clearUiState();
  clearCourseMemory();
  nav.reset();
}

/** One-time boot cleanup so retired keys do not linger on existing installs. */
export function dropRetiredUiKeys(): void {
  for (const key of RETIRED_UI_KEYS) removeUi(key);
}