# Development notes

Technical notes behind the [README](../README.md).

## Layout

Each view gets one of three modes, from the pane width:

- `wide`: the free margins already fit the columns.
- `reserve`: the text column is narrowed with inline padding on `.cm-sizer` / `.markdown-preview-sizer` to make room.
- `narrow`: there's no room, so notes are hidden; numbers (⊕ for unnumbered notes) expand them inline, and block notes show inline.

Columns: numbered notes go on the primary side (right, or left with `cssclasses: sidenotes-left`); unnumbered notes go on the opposite side when *Unnumbered notes in the opposite margin* is on and both columns fit. Otherwise they share the primary column. `computeLayout` tries the preferred widths and shrinks towards the minimums before giving up a column.

The decision is made from the column's *natural* geometry, measured with our padding briefly removed, so it can't feed back on itself whatever themes or plugins (e.g. editor-width-slider) do to the column. A ResizeObserver on the column box re-measures when something else resizes it.

`placeNotes` stacks each column independently. In *clip* mode a note keeps its natural top and is cut off where the next note starts (at least two lines show). In *stack* mode it pushes the next note down. Both apply the maximum note height. Cut-off notes get a fade and a ⋯ marker; hover expands them over their neighbours, and a click (or clicking the number) pins them open until a click elsewhere or <kbd>Esc</kbd>. Layout always uses the cut-off height, so expanding never moves other notes.

## Architecture

- `parser.ts`: one parser for both views. It produces an index of notes, in-text marks and hidden blocks, skipping code, frontmatter, math and `%%comments%%`. `mapIndex` is the typing fast path: when an edit can't affect note syntax, positions are shifted instead of re-parsing. It's fuzz-tested against a full parse (`bun test/fuzz.ts`).
- `livepreview.ts`: a CM6 `StateField` (index + decorations: superscript numbers, hidden definitions/fences, narrow-mode block widgets) and a `ViewPlugin` overlay. Notes are absolutely positioned in a layer inside `.cm-scroller`, outside the editor content, positioned with `coordsAtPos` in CM's measure cycle and stacked to avoid overlaps. Only notes whose anchor is inside CM's rendered viewport exist, so the cost stays the same however long the note gets.
- `reading.ts`: a post-processor that swaps Obsidian's `sup.footnote-ref` for our marks (mapped via section line info), plus a per-view overlay with the same layout logic.
- `highlight.ts`: hover/edit linking (number pills plus phrase highlight).
- `ops.ts`: delete / convert / tidy as pure text edits (`bun test/ops.test.ts`); applied as CM transactions in Live Preview and through `vault.process` in Reading view.
- `menu.ts`: the right-click menu on notes and numbers.
- `minieditor.ts`: Markdown colouring and `[[` autocompletion (`@codemirror/autocomplete`, provided by Obsidian) for the margin editor.
- `print.ts`: PDF export. Obsidian renders the note into `body > .print`; a MutationObserver turns its footnotes into floated margin notes (Tufte-CSS style) before printing. Block-note bodies print as plain text.
- `card.ts`: a note element showing rendered markdown, with a nested CodeMirror editor while editing.

Debug handles in the console: `editor.cm.dom.tsnOverlay` (the Live Preview overlay instance), `app.plugins.plugins['tufte-sidenotes'].debug.render(md, el, path)` (render like Obsidian, e.g. into a fake `.print` container to preview PDF output).

## Demo and screenshots

`demo/` has the note (`Sidenotes demo.md`) and the generated figure used for the README screenshots. Copy both into a vault to reproduce them.

## Build

```
npm install
npm run dev      # watch + copy into the test vault
npm run deploy   # minified build + copy
npx tsc          # typecheck
bun test/parse.test.ts ; bun test/ops.test.ts ; bun test/fuzz.ts ; bun test/perf.ts
```

`npm run deploy` installs into the vault named by `VAULT=/path/to/vault`, or by a `.vault` file in the repo folder (git-ignored).

## Known limitations

- Footnotes inside Live Preview tables are rendered by Obsidian's table widget as plain text (`heretbl-style text`). The note still appears in the margin, aligned with the table.
- Refs inside rendered callouts in Live Preview align to the callout, not the exact line.
- While the margin editor has focus, app hotkeys don't reach the main editor (on purpose, so `Ctrl+Z` undoes inside the note).
- PDF export is verified by simulation (rendering into a `.print` container under print media), not by a real export run. Block-note bodies print as plain text.
- Mobile: no desktop-only APIs are used, and every hover interaction has a tap equivalent, but it hasn't been run on a device. On mobile, Obsidian's editing toolbar acts on the main editor, not the margin editor.
- Very tall stacks of notes can drift below their anchors (inherent to sidenotes); notes whose anchor is far off-screen aren't drawn.
