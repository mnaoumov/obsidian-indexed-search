# `Excalidraw` drawings

## `Excalidraw` drawing data

Issue #1 asked for it, decided 2026-11-20. An `Excalidraw` note keeps its scene as JSON, compressed to base64 by default, in a fenced `compressed-json` or `json` block under its `Drawing` heading, and core Search matches it, so a short term lists drawings whose base64 holds it by chance. `src/search/excalidraw-drawing.ts` handles it, behind the opt-in `shouldIgnoreExcalidrawDrawings`:

- **Core still decides, on masked text.** `ignoreExcalidrawDrawings` wraps the compiled query's own `match` (core's `startSearch` callback calls `a.match(file, content)` on the query it just stored in `searchQuery`; catalyst 1.15.1, `app.js` line 126298) so it sees the note with that block's body blanked to spaces. The length and the line breaks are kept, so core's result ranges still point into the note as written. The pane patch wraps it inside the queue component's `start` wrapper; the API's `createSearchQuery` wraps it too.
- **A note is a drawing when its frontmatter has `excalidraw-plugin`**, read from the text for the mask.
- **The index is unchanged and still narrows only a superset.** It indexes the text as written. While the setting is on, a note the metadata cache marks as a drawing, or has no cache for, stays out of the narrowing universe, because blanking can give the masked text trigrams of spaces and line breaks the indexed text lacks.
