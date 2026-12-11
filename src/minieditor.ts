/*
 * Extras for the small editor inside a margin note: lightweight Markdown
 * highlighting and [[link]] autocompletion.
 */
import { App, prepareFuzzySearch, TFile } from "obsidian";
import { Decoration, EditorView, MatchDecorator, ViewPlugin, ViewUpdate, DecorationSet } from "@codemirror/view";
import { autocompletion, Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import type { Extension } from "@codemirror/state";

// One pass over each line; the named group decides the class.
const MD =
	/(?<strong>\*\*[^*\n]+\*\*|__[^_\n]+__)|(?<em>(?<![*\w])\*[^*\s][^*\n]*\*(?!\*)|(?<![_\w])_[^_\s][^_\n]*_(?![_\w]))|(?<code>`[^`\n]+`)|(?<link>!?\[\[[^\]\n]+\]\]|\[[^\]\n]+\]\([^)\n]+\))|(?<hl>==[^=\n]+==)|(?<strike>~~[^~\n]+~~)|(?<list>^\s*(?:[-*+]|\d+[.)])\s)|(?<heading>^#{1,6}\s.*)/g;

const marks: Record<string, Decoration> = {};
const markFor = (name: string) => (marks[name] ??= Decoration.mark({ class: "tsn-md-" + name }));

const decorator = new MatchDecorator({
	regexp: MD,
	decoration: (m) => {
		const g = m.groups ?? {};
		const name = Object.keys(g).find((k) => g[k] !== undefined) ?? "strong";
		return markFor(name);
	},
});

const markdownHighlight = ViewPlugin.fromClass(
	class {
		decorations: DecorationSet;
		constructor(view: EditorView) {
			this.decorations = decorator.createDeco(view);
		}
		update(u: ViewUpdate) {
			this.decorations = decorator.updateDeco(u, this.decorations);
		}
	},
	{ decorations: (v) => v.decorations },
);

function linkSource(app: App, sourcePath: () => string) {
	const apply =
		(file: TFile, alias?: string) =>
		(view: EditorView, _c: Completion, from: number, to: number) => {
			const text = app.metadataCache.fileToLinktext(file, sourcePath(), true) + (alias ? "|" + alias : "");
			const close = view.state.sliceDoc(to, to + 2) === "]]" ? "" : "]]";
			view.dispatch({ changes: { from, to, insert: text + close }, selection: { anchor: from + text.length + 2 } });
		};

	return (ctx: CompletionContext): CompletionResult | null => {
		const m = ctx.matchBefore(/\[\[[^[\]\n|#^]*$/);
		if (!m) return null;
		const from = m.from + 2;
		const query = m.text.slice(2).trim();
		const search = query ? prepareFuzzySearch(query) : null;
		const scored: { score: number; c: Completion }[] = [];
		const recent = new Map(app.workspace.getLastOpenFiles().map((p, i) => [p, i] as const));
		for (const f of app.vault.getFiles()) {
			const name = f.extension === "md" ? f.basename : f.name;
			const folder = f.parent && f.parent.path !== "/" ? f.parent.path : "";
			const r = search ? search(name) ?? search(f.path) : { score: -(recent.get(f.path) ?? 1000) };
			if (r) scored.push({ score: r.score, c: { label: name, detail: folder, apply: apply(f) } });
			if (!search) continue;
			const aliases = app.metadataCache.getFileCache(f)?.frontmatter?.aliases;
			for (const a of Array.isArray(aliases) ? aliases : typeof aliases === "string" ? [aliases] : []) {
				const ra = search(String(a));
				if (ra) scored.push({ score: ra.score, c: { label: String(a), detail: "→ " + name, apply: apply(f, String(a)) } });
			}
		}
		scored.sort((a, b) => b.score - a.score);
		return { from, options: scored.slice(0, 40).map((s) => s.c), filter: false };
	};
}

export function miniEditorExtensions(app: App, sourcePath: () => string): Extension[] {
	return [
		markdownHighlight,
		autocompletion({ override: [linkSource(app, sourcePath)], icons: false, activateOnTyping: true }),
		EditorView.theme({
			".cm-tooltip.cm-tooltip-autocomplete": {
				background: "var(--background-secondary)",
				border: "1px solid var(--background-modifier-border)",
				borderRadius: "var(--radius-m)",
				boxShadow: "var(--shadow-s)",
				fontSize: "var(--font-ui-small)",
				padding: "4px",
			},
			".cm-tooltip.cm-tooltip-autocomplete > ul": { fontFamily: "var(--font-interface)", maxHeight: "16em" },
			".cm-tooltip.cm-tooltip-autocomplete > ul > li": { padding: "3px 8px", borderRadius: "var(--radius-s)", color: "var(--text-normal)" },
			".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": {
				background: "var(--background-modifier-hover)",
				color: "var(--text-normal)",
			},
			".cm-completionDetail": { color: "var(--text-faint)", marginLeft: "0.8em", fontStyle: "normal" },
			".cm-completionMatchedText": { textDecoration: "none", color: "var(--text-accent)" },
		}),
	];
}
