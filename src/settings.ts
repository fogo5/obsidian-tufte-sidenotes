export interface SidenoteSettings {
	livePreview: boolean;
	readingView: boolean;
	hideDefinitions: boolean;
	/** Preferred sidenote column width (px). */
	noteWidth: number;
	/** Below this, fall back to tap-to-expand. */
	minNoteWidth: number;
	/** Never squeeze the text column below this to make room (px). */
	minTextWidth: number;
	/** Gap between text and sidenote column (px). */
	gap: number;
	/** Vertical gap between stacked notes (px). */
	spacing: number;
	/** What to highlight in the text while hovering / editing a note. */
	hoverHighlight: "sentence" | "number" | "off";
	/** Start editing a note on single click (click-drag still selects) or double click. */
	editTrigger: "click" | "dblclick";
	/** Cap tall notes to this height (px) and expand them on hover; 0 = off. */
	maxNoteHeight: number;
	/** Notes that would overlap: cut off where the next starts (stay level with their line), or push down. */
	crowded: "clip" | "stack";
	/** Unnumbered notes (^[...], ```marginnote) go in the opposite margin, Gwern-style. */
	marginNotesLeft: boolean;
	/** Width of that opposite column (px). */
	leftNoteWidth: number;
}

export const DEFAULT_SETTINGS: SidenoteSettings = {
	livePreview: true,
	readingView: true,
	hideDefinitions: true,
	noteWidth: 280,
	minNoteWidth: 160,
	minTextWidth: 380,
	gap: 32,
	spacing: 10,
	hoverHighlight: "sentence",
	editTrigger: "click",
	maxNoteHeight: 240,
	crowded: "clip",
	marginNotesLeft: true,
	leftNoteWidth: 180,
};
