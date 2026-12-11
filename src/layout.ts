import type { SidenoteSettings } from "./settings";
import type { NoteCard } from "./card";

export type Mode = "wide" | "reserve" | "narrow";
export type Side = "right" | "left";
const other = (s: Side): Side => (s === "right" ? "left" : "right");

/**
 * Natural geometry of a view: measured with our reserve padding removed, in px
 * relative to the left edge of the scroll pane. Layout decisions are made only
 * from this, so they can't feed back on themselves (themes/plugins may size the
 * column in ways that don't shrink linearly with padding).
 */
export interface Natural {
	paneW: number;
	boxLeft: number;
	boxRight: number;
	/** Text column incl. a line-number gutter. */
	contentLeft: number;
	contentRight: number;
	/** Side for numbered notes (right, or left with cssclass sidenotes-left). */
	side: Side;
}

export interface LayoutResult {
	mode: Mode;
	/** Column widths per side (0 = no column there). */
	width: Record<Side, number>;
	/** Padding added to the text column per side. */
	reserve: Record<Side, number>;
	/** Where numbered / unnumbered notes go. */
	numberedSide: Side;
	unnumberedSide: Side;
}

const EDGE = 16; // keep notes this far from the pane edge

/**
 * Decide the columns. Numbered notes go on `side`; unnumbered ones go to the
 * opposite margin when that's enabled and there's room, else they share the
 * numbered column; with no room for any column, notes fold inline (narrow).
 */
export function computeLayout(g: Natural, s: SidenoteSettings, has: { numbered: boolean; unnumbered: boolean }): LayoutResult {
	const free: Record<Side, number> = { left: g.boxLeft - EDGE, right: g.paneW - g.boxRight - EDGE };
	const text = g.contentRight - g.contentLeft;
	const primary = g.side;
	const secondary = other(primary);

	const fit = (cols: { side: Side; pref: number; min: number }[]) => {
		for (let t = 1; t >= -0.001; t -= 0.25) {
			const width: Record<Side, number> = { left: 0, right: 0 };
			const reserve: Record<Side, number> = { left: 0, right: 0 };
			for (const c of cols) {
				width[c.side] = Math.floor(c.min + (c.pref - c.min) * t);
				reserve[c.side] = Math.max(0, Math.ceil(width[c.side] + s.gap - free[c.side]));
			}
			if (text - reserve.left - reserve.right >= s.minTextWidth)
				return { width, reserve, mode: (reserve.left || reserve.right ? "reserve" : "wide") as Mode };
		}
		return null;
	};
	const main = { side: primary, pref: s.noteWidth, min: s.minNoteWidth };
	const split = { side: secondary, pref: s.leftNoteWidth, min: Math.min(s.minNoteWidth, s.leftNoteWidth) };

	if (s.marginNotesLeft && has.unnumbered) {
		const r = has.numbered ? fit([main, split]) : fit([split]);
		if (r) return { ...r, numberedSide: primary, unnumberedSide: secondary };
	}
	const r = fit([main]);
	if (r) return { ...r, numberedSide: primary, unnumberedSide: primary };
	return {
		mode: "narrow",
		width: { left: 0, right: 0 },
		reserve: { left: 0, right: 0 },
		numberedSide: primary,
		unnumberedSide: primary,
	};
}

export function sameLayout(a: LayoutResult | null, b: LayoutResult | null): boolean {
	return !!a && !!b && JSON.stringify(a) === JSON.stringify(b);
}

/** Run a measurement with our reserve padding temporarily removed (forces one layout). */
export function withoutReserve<T>(sizer: HTMLElement, fn: () => T): T {
	const r = sizer.style.getPropertyValue("padding-right");
	const l = sizer.style.getPropertyValue("padding-left");
	sizer.style.removeProperty("padding-right");
	sizer.style.removeProperty("padding-left");
	try {
		return fn();
	} finally {
		if (r) sizer.style.setProperty("padding-right", r, "important");
		if (l) sizer.style.setProperty("padding-left", l, "important");
	}
}

/**
 * Mode classes on the view container; the reserve padding goes inline on the
 * column (sizer) so layout never depends on when styles.css loads.
 */
export function applyContainerState(el: HTMLElement, sizer: HTMLElement | null, r: LayoutResult | null) {
	if (sizer) {
		sizer.style.removeProperty("padding-right");
		sizer.style.removeProperty("padding-left");
		if (r?.mode === "reserve") {
			if (r.reserve.right) sizer.style.setProperty("padding-right", r.reserve.right + "px", "important");
			if (r.reserve.left) sizer.style.setProperty("padding-left", r.reserve.left + "px", "important");
		}
	}
	el.toggleClass("tsn-active", !!r);
	el.toggleClass("tsn-wide", r?.mode === "wide");
	el.toggleClass("tsn-reserve", r?.mode === "reserve");
	el.toggleClass("tsn-narrow", r?.mode === "narrow");
	el.toggleClass("tsn-left", !!r && r.numberedSide === "left");
	el.toggleClass("tsn-split", !!r && r.mode !== "narrow" && r.numberedSide !== r.unnumberedSide);
}

export function sideOf(el: HTMLElement): Side {
	return el.classList.contains("sidenotes-left") ? "left" : "right";
}

// ---------------------------------------------------------------- placement

export interface PlaceItem {
	card: NoteCard;
	/** Natural top: level with the anchor (layer coordinates). */
	top: number;
	/** Full height of the note, and the part of it that isn't the body (number line, padding). */
	full: number;
	chrome: number;
	/** Document order, to break ties on the same line. */
	order: number;
	numbered: boolean;
}

export interface PlaceGeometry {
	/** Current text column edges and layer origin (viewport px). */
	contentLeft: number;
	contentRight: number;
	layerLeft: number;
	/** Reserve currently applied, to correct for a change made in this same pass. */
	appliedReserve: Record<Side, number>;
	/** Height of two lines of note text: the least a clipped note shows. */
	minVisible: number;
}

/**
 * Position notes in their columns; each column is stacked independently.
 * - stack: a note that would overlap pushes the next one down.
 * - clip: each note stays level with its line and is cut off (with a fade)
 *   where the next one starts, still showing at least two lines.
 * Both honour the maximum note height. Notes being edited are never clipped.
 */
export function placeNotes(items: PlaceItem[], r: LayoutResult, g: PlaceGeometry, s: SidenoteSettings) {
	const cap = s.maxNoteHeight > 0 ? s.maxNoteHeight : Infinity;
	for (const side of ["left", "right"] as Side[]) {
		const col = items
			.filter((it) => (it.numbered ? r.numberedSide : r.unnumberedSide) === side)
			.sort((a, b) => {
				const d = a.top - b.top;
				return Math.abs(d) < 8 ? a.order - b.order : d; // superscripts sit a bit higher than raw text
			});
		if (!col.length) continue;
		const width = r.width[side];
		const dLeft = r.reserve.left - g.appliedReserve.left;
		const dRight = r.reserve.right - g.appliedReserve.right;
		const x =
			side === "right"
				? g.contentRight - dRight - g.layerLeft + s.gap
				: g.contentLeft + dLeft - g.layerLeft - s.gap - width;
		let bottom = -Infinity;
		col.forEach((it, i) => {
			const top = Math.max(it.top, bottom + s.spacing);
			let visible = it.full;
			if (!it.card.editing) {
				const least = g.minVisible + it.chrome;
				visible = Math.min(visible, Math.max(cap + it.chrome, least));
				if (s.crowded === "clip" && col[i + 1]) visible = Math.min(visible, Math.max(col[i + 1].top - s.spacing - top, least));
			}
			const clipped = visible < it.full - 1;
			it.card.applyPlacement({
				x: Math.round(x),
				y: Math.round(top),
				width,
				side,
				bodyMax: clipped ? Math.max(0, Math.floor(visible - it.chrome)) : null,
			});
			bottom = top + visible;
		});
	}
}
