## Components

This package is the client's only component library. `app`, `session-ui`, `gui-plugins` and `desktop` render these components; they never define their own buttons, inputs, dialogs, menus, popovers or segmented switches.

### Layout

One directory per component, named after it. The directory holds every file the component owns:

```
src/<group>/<name>/
  <name>.tsx          the component
  <name>.css          its own layout and states
  <name>.stories.tsx  optional
  <name>.test.ts      optional
```

`<group>` is one of `actions`, `forms`, `navigation`, `overlays`, `feedback`, `data-display`, `typography`, `layout`, `components`. Nothing sits at a group's top level except a stylesheet shared by several siblings in that group (`actions/submit.css`); a bare `*.tsx` in a group root is a structure bug.

| Group | Owns |
| --- | --- |
| `actions` | button, icon-button, split-button |
| `forms` | checkbox, field, inline-input, radio, search-list, select, switch, text-input, textarea, typeahead |
| `navigation` | menu, segmented-control, tabs, tab-state-indicator |
| `overlays` | dialog, tooltip |
| `feedback` | activity-ring, glow-orb, loader, progress-circle, toast |
| `data-display` | accordion, avatar, badge, diff-changes, keybind, line-comment, project-avatar, project-folder |
| `typography` | slash, text-shimmer, wordmark |
| `layout` | divider |
| `components` | everything without a better group: card, list, logo, hover-card, popover, spinner, progress, scroll-view, typewriter, text-reveal, image-preview, … |

`components/` is the fallback, not a junk drawer: a component moves to a real group as soon as one fits. `app-icons/`, `file-icons/` and `provider-icons/` are asset directories (sprite plus its type map), not components. `motion-spring`, `popover-card`, `menu-scroll`, `image-flight` and `image-zoom` are internal modules of a neighbour; they are exported for the inside of the library, not offered as UI.

### Reuse

- Import through the package entry, `@vulkara/ui/<name>`. Never import a deep path such as `@vulkara/ui/src/components/card/card` and never reach into another package's source.
- Search this package before writing UI. An interface that needs a control that already exists here extends that control; it does not re-implement it with local CSS.
- A new variant, size or state is a prop on the shared component (`size="compact"`, `data-tone`, `data-schema`), mapped to CSS inside the component. Callers do not override a component's radius, height, font size, colour or indicator.
- Anything that reads as a mutually exclusive switch over one region uses `SegmentedControl`. A row of hand-written `<button aria-pressed>` with its own track and pill is the same control written wrong.
- Icons are `Icon` from `@vulkara/ui/icon`. Do not ship inline `<svg>` for a glyph that exists in the catalog.

### Styles

- Colours, radii, font sizes, line heights, motion durations and stacking layers come from `src/styles/`. A component stylesheet uses those tokens and nothing else; literal colours stay in the token files.
- Rules that span components live in `src/styles/patterns/` (semantic tones, error feedback, confirmation dialogs, z-index layers) and are imported once by `src/styles/index.css`. A component does not restyle them locally.
- A component's stylesheet styles its own box, spacing and internal states. It does not set page margins, position itself into a shell layout, or reach across to a parent's internals.
- The design language itself is `docs/design-language.md`. When a component needs a rule the spec does not cover, add it there first, then implement it.

## Localization

- NEVER hardcode user-visible English strings in production code. ALWAYS use an i18n key for component defaults, visible copy, placeholders, accessible labels, tooltips, dialogs, toasts, empty states, and displayed errors.
- Chinese is the first language of the client UI. Feature work writes the Simplified Chinese copy in `zh.ts` together with each new key; `en.ts` stays the typed key source and the runtime fallback. Every other locale lands separately after language review.
- Render count-sensitive copy through `plural(baseKey, count, params)`. Never select or pass `.zero`, `.one`, `.two`, `.few`, `.many`, or `.other` variants to `t(...)`; `pluralForm(...)` is reserved for components that animate individual grammatical forms.
- When migrating existing copy to i18n, preserve the English text byte-for-byte unless the task explicitly requests a copy change.
- NEVER change existing English text or English keys to facilitate translation. English is intentional, designer-written source copy; adapt locale-specific translations and i18n mechanics around it.
- Use `tDynamic(...)` when runtime-generated English source copy has keyed non-English alternatives. Do not branch on the active locale in feature code.
- Do not translate from model knowledge alone. Verify terminology and grammar with Unicode CLDR locale/plural data, Microsoft Localization Style Guides and terminology, Apple localization/style guidance and localized platform UI, Mozilla localization style guides, Mozilla Pontoon, and the Firefox localization corpus at `github.com/mozilla-l10n/firefox-l10n`.
- For developer-facing terminology, prefer established usage in the target language's developer community over literal translations. Cross-check maintained Firefox, KDE, and VS Code localizations, using at least two independent corpora when available. Keep established English loanwords and acronyms instead of inventing unfamiliar terms.
- Translate whole UI phrases in context rather than substituting glossary words. Audit recurring concepts for consistency and review every exact-English value; retain it only when it is an intentional product/provider/tool name, URL, code token, keyboard legend, acronym, asset name, or established borrowing.
- Record the corpora used and flag uncertain or regional terminology in review notes.
- Also use the relevant language authority or official dictionary for the locale (for example RAE/Fundéu, FranceTerme, Duden, TDK, Kotus/Kielitoimiston sanakirja, Språkrådet/Bokmålsordboka, Rada Języka Polskiego/PWN, the Russian and Arabic language academies, the Ukrainian Orthography, Taiwan MOE dictionaries, or the Royal Society of Thailand). Treat the English dictionary as the semantic source of truth and preserve placeholders, code identifiers, product names, and keyboard labels.

## State

- Lifecycles in shared components follow the State Machines section of `packages/app/AGENTS.md`. A component that accepts a controlled value keeps one source of truth with an explicit `controlled | uncontrolled` mode in its machine, and keeps its public props API compatible. Precedent: `src/hooks/list-machine.ts`.

## Typography

- Use the shared typography metrics instead of copying solid line heights from design exports: `--line-height-tight` is `14px`, `--line-height-compact` is `20px`, and `--line-height-base` is `22px`.
- Text at `13px` must use at least the compact `20px` line height. A `13px` solid line box can clip `g`, `j`, `p`, `q`, and `y` when the text or an ancestor truncates or hides overflow.
- Reserve `line-height: 1` and `leading-none` for non-text glyphs, icons, or deliberately reviewed display marks. Do not compensate text with transforms, negative margins, or clip-padding hacks.
- `TextShimmer` inherits font metrics. Put typography overrides on its parent when they must supersede the component defaults.
- Fonts follow the Fonts section of `packages/app/AGENTS.md`: use `var(--font-family-sans)` or `var(--font-family-mono)` and their aliases, never a literal family, and never add font files or `@font-face` rules here.
