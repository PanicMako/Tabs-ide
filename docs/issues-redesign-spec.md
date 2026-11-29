# Issues redesign spec (Folio and Triage)

Two new layouts for the Issues dialog, built on the shared `useIssueWorkspace` model. **Classic** (today's look) stays unchanged and selectable. The switcher ("Classic / Folio / Triage") lives in each layout's overflow menu and in Classic's header. **Folio** is the default.

The bar is Settings → Themes (`settings/theme-collection.css`): editorial, quiet, typographic, generous whitespace, hairlines instead of boxes, text tabs with a 1px underline instead of pills, a sticky detail pane on the right.

## Non-negotiable rules (from the user)

- **No AI-generated look:** no pills or bubbles behind text, no coloured glows, no accent-coloured side borders, no gradient washes. Use neutral surfaces, hairline neutral borders (`var(--border)`, or `color-mix(in srgb, var(--border) 55%, transparent)` for inner dividers) and real typographic hierarchy. Selection and hover are neutral (`bg-muted/40` to `/60`, plus a foreground text colour).
- **Fonts come from the theme only.** Use the CSS roles: `--font-display` (big headings), `--font-section` (+ `-weight`, `-transform`, `-tracking`) for small section labels, `--font-row` (+ `-weight`, `-tracking`) for row titles, `--font-supporting` for descriptions, `--font-ui-meta` for small metadata, `--font-mono` only for real identifiers (issue keys, repo slugs). Copy the pattern from `settings/SettingsLayout.tsx` (`SettingsRow`, `SettingsSubheading`). Never hardcode a font family.
- **One radius system:** only `--radius-surface`, `--radius-control` or `data-shape` roles from `apps/web/src/radii.css`. Never hardcode a radius.
- **No native controls:** use the app's `Menu`, `Select`, `Input`, `Kbd`, `Skeleton` and similar components from `components/ui`. Use themed scrollbars (whatever the app already uses).
- **Motion:** GSAP through the existing hooks (`hooks/useGsapSurface.ts`: `useGsapEnter(kind)`, `useGsapSurface`; `hooks/useGsap.ts`: `useGsapStagger`, `useGsapFadeIn`, `useGsapTabTransition`; `lib/motion.ts`). Quick (120 to 300 ms), exits shorter than entrances, no overshoot or bounce, no `animate-in` classes. Respect reduced motion (the hooks already do).
- **Accessibility:** every control keeps an accessible name. Keyboard works without a mouse. Visible focus ring (`focus-visible:ring-2 ring-ring`).
- Keep the accessible names the existing browser tests use ("Search issues", "Filter by status", "Sort issues", "Refresh issues", "Issue list", "Issue details", "New issue", "Open by URL", "Issue URL", tracker-settings button text, "More issues", and so on) so the same tests can run against each layout.

## Shared: dialog shell

- Bigger and calmer: `DialogPopup` at about `h-[min(48rem,92dvh)] max-w-6xl`, no default `DialogHeader` (each layout draws its own chrome). Keep a `DialogTitle` (visually hidden is fine) for accessibility.
- Close: icon button at top right, as today.
- **Overflow menu (`⋯`, "More issue actions"):** Open by URL, Issue tracker settings (or Connect/Manage Linear), Refresh, then a "Layout" group with Classic, Folio and Triage as radio items. Open by URL opens an inline row under the header with a borderless input and an "Open issue" button, animated in with `useGsapEnter("part")`.

## Folio (default): editorial split

Grid `minmax(20rem, 2fr) minmax(0, 3fr)`, hairline between the panes.

**Header (full width, about 28px padding):**
- Line 1: small section label in the `--font-section` role, `ISSUES · {projectName}`, muted.
- Line 2: display heading, `{count} open` (or "closed" / "issues" to match the status filter), about 28 to 30px, `letter-spacing: -1px`, `font-weight: 500`, `--font-display`. Use "…" while loading; count = loaded entries, with a trailing "+" when more pages exist.
- Right side: tracker identity as quiet meta ("GitHub", then the repo slug in mono), the scope picker when there are several scopes, then a solid neutral **New issue** button (`variant="default"`), then `⋯`.

**Filter rail (left pane top):**
- Status as underline text tabs (Open / Closed / All) with small muted counts where known. Same look as `.theme-collection-filter`, and the 1px underline **slides** between tabs with GSAP (animate x and width; 200 ms). This is Folio's signature detail. Keep `role="radiogroup"`/`radio`, or tabs semantics, with the accessible name "Filter by status".
- Below: a borderless search field with a leading search icon and a trailing `Kbd` hint `/`. Typing filters live (debounce about 250 ms, `setQuery`). Enter submits immediately. If a test needs the "Search" button, keep a visually hidden submit button.
- One quiet line of text menus separated by a middle dot: `Labels ▾ · Assignee ▾ · Recently updated ▾ · Saved views ▾`. Text triggers, not pills. Active filters read inline ("Labels: bug, ui ×") with a clear ×.

**List:**
- Rows separated by inner hairlines, about 14px vertical padding.
- Leading state glyph: open = hollow circle, closed = check-circle, both `currentColor` and muted, no colour fills.
- Title in the `--font-row` role, 13.5px, one line, truncated. Hover and selected: foreground text and `bg-muted/40`.
- Meta line in `--font-ui-meta`, muted: `#123` in mono · up to 2 labels as plain text, each preceded by a 6px dot in the label's own colour if the API provides one (that dot is the only colour allowed) · relative updated time · assignee initials in a small neutral circle at the right edge.
- Keyboard: ↑/↓ or j/k move the selection (roving focus), Enter or o opens, `/` focuses search, `n` opens New issue (only when focus is not in a text field).
- Loading: 6 `Skeleton` rows shaped like real rows.
- Rows stagger in on first load and on filter change (`useGsapStagger`, about 20 ms apart, opacity plus 4px y).
- "More issues" as a quiet text button at the end of the list.

**Right pane (sticky detail):**
- **Nothing selected:** a composed empty state. A big muted numeral (the open count, `--font-display`, about 64px, low opacity), then "Pick an issue to read it here" in `--font-supporting`, then a row of keyboard hints using `Kbd`: `↑ ↓` Move, `↵` Open, `N` New issue, `/` Search.
- **Empty list:** "Nothing open." (display) plus one supporting line and a text-button "Create an issue". The no-tracker state: "Connect an issue tracker" plus the list of supported hosts as supporting text, and a button that opens tracker settings.
- **Detail:** use the shared side panel with `presentation="editorial"`:
  - meta line: key in mono · state · "opened by X, 3 days ago"
  - title in `--font-display`, about 22px, `-0.5px` tracking
  - a two-column definition list (Assignees, Labels, Milestone if any, Updated) with hairline rows
  - the body in markdown
  - sections (Linked pull requests, Agent work, Activity, Comments) introduced by small `--font-section` labels with a hairline above, not boxed cards
  - the comment composer at the end with a borderless textarea and hairline top
- When the selection changes, cross-fade the pane (`useGsapEnter("panel")` keyed on the issue).

## Triage: keyboard-first single list

For power users. One column, full width, dense.

**Command bar (top):**
- A single large borderless input (about 18px, `--font-sans`) with leading search icon, placeholder `Search issues, or filter: is:closed label:bug assignee:me sort:new`, accessible name "Search issues".
- Parse tokens as you type: `is:open|closed|all` → status, `label:x` (repeatable) → labels, `assignee:x` → assignee, `sort:new|updated` → sort. The remaining free text → query. Put the parser in a pure, unit-tested module (`issues/triageQuery.ts` + `triageQuery.test.ts`).
- Under it, active filters read as plain text with × buttons, separated by middle dots (not chips). Right side: result count, New issue, `⋯`.

**List:**
- Grouped by last update: Today, This week, Earlier. Sticky group headers in the `--font-section` role, with a small muted count.
- Each row on one line: state glyph · key (mono, muted) · title (`--font-row`) · labels as dot+text (max 2) · assignee initials · relative time aligned right.
- Hover or focus reveals quiet icon actions at the right: Start conversation (when allowed), Copy link, Open in browser. Each has an accessible name and a tooltip.
- **Signature interaction:** Enter or click expands the row **in place** into the editorial detail (shared side panel, `presentation="editorial"`), animating height with GSAP (about 220 ms, no overshoot). Esc collapses. Only one row is open at a time. ↑/↓ move between rows; moving away from an expanded row keeps it open until Esc or another Enter.
- Create, tracker settings and Linear settings open as a sheet from the right inside the dialog (`useGsapEnter("sheet-right")`, hairline left edge, blurred neutral backdrop over the list).

**Footer legend (thin bar, hairline top):** `↑↓` Move · `↵` Expand · `Esc` Collapse · `N` New · `/` Search · `⋯` More. `Kbd` plus `--font-ui-meta`, muted.

## Quality bar

Before reporting done, check every new surface against the rules above. Nothing may look like a pill, chip, glow, coloured edge or gradient. All text uses theme font roles. All radii come from tokens. Every interaction animates in and out. Each layout must also work at the dialog's smallest size (narrow: Folio stacks list then detail with a back button, as Classic does today).
