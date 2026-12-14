# Chrome AI Translator

Vocabulary for the extension's translation experiences, including concepts agreed during design. Current behavior and implementation responsibilities are described in the [architecture reference](docs/architecture.md).

## Language

**Text Translation**:
Translation of text supplied directly by the reader, with the source and translated text available for comparison and copying.
_Avoid_: manual translation, paste mode, Side Panel Translation

**Inline Translation**:
Translation of a page's article content in place, one Semantic Block at a time as the reader scrolls. Page-owned inline elements survive the replacement and may move with the translated word order.
_Avoid_: in-page translation, overlay translation, live translation, text-node translation

**Failed Semantic Block**:
A Semantic Block for which no acceptable Inline Translation could be safely applied, leaving its original content in place. Its failure is independent of sibling Semantic Blocks.
_Avoid_: failed translation, rejected result, request failure

**Unsupported Semantic Block**:
A **Failed Semantic Block** whose page structure prevents safe **Inline Translation** before a translation request can be sent. Layout containers and controls with no prose of their own fall outside this category.
_Avoid_: skipped block, API failure

**Partial Translation**:
An applied **Inline Translation** that still contains a material amount of source-language prose after its allowed repair. Isolated technical names, including each item of a punctuated list of names, and **Source Syntax** may retain their original spelling. **Language Examples** and **Invocation Phrases** may retain their original wording alongside their target-language meanings.
_Avoid_: warning, degraded translation, incomplete result

**Language Example**:
A source-language expression presented to explain its own wording, grammar, or style, whose original form remains available alongside its meaning in the target language. Quotation or emphasis alone does not make prose a Language Example.
_Avoid_: protected quote, untranslated example, Source Syntax

**Invocation Phrase**:
A natural-language expression the source presents for the reader to type or say to invoke a feature. The original wording remains available alongside its meaning in the target language.
_Avoid_: Language Example, Source Syntax, protected quote

**Semantic Block**:
The own prose of one paragraph, heading, list item, quotation, caption, disclosure summary, term or definition, or table cell, taken whole by Inline Translation and excluding any Block Child.
_Avoid_: node, chunk, segment, fragment

**Block Child**:
A page-owned block-level child at the leading or trailing edge of a Semantic Block's own prose, retained in its position and excluded from that parent's translation. Semantic Blocks within it have independent translations.
_Avoid_: block atom, nested chunk, protected block

**Inert Page Node**:
A page-owned node whose identity is preserved but that exposes no visible or accessible language, role, focus, action, or editing semantics, such as a separator comment, a text-free decoration, or a decorative symbol without letters or digits that is hidden from assistive technology. A hidden responsive alternative may contain text when its visible counterpart is structurally identifiable; other hidden prose is not inert.
_Avoid_: decorative atom, trusted node, opaque node

**Placeholder Token**:
A stand-in for page-owned structure that Inline Translation preserves while reordering the surrounding prose, including links, code, wrappers and Inert Page Nodes.
_Avoid_: bare token (ambiguous with a model token or a request correlation token), marker, tag, sentinel, protected span

**Source Syntax**:
Visible page-owned notation whose spelling and delimiters carry meaning, such as an unambiguous repository coordinate, path, bracketed choice, or a whole block that is one command line introduced by a shell prompt, preserved unchanged by Inline Translation. Ordinary linguistic abbreviations remain translatable prose; Source Syntax is distinct from a Placeholder Token inserted by the extension.
_Avoid_: code, literal token, protected text, technical term

**Inline Translation Session**:
One page visit over which the Session Budget and reusable Inline Translations persist. It ends when the page is reloaded or left, rather than when translation is stopped or original text is restored.
_Avoid_: reading session, run, operation, tab session

**Inline Translation Operation**:
One active stretch of Inline Translation within a Session, ending when the reader stops it or restores original text. Starting while it is active rescans visible content within the same Operation.
_Avoid_: run (used by diagnostics for a batch request), session (the whole page visit)

**Session Budget**:
A runaway guard on cumulative serialized Semantic Block record cost within one Inline Translation Session, including reported repairs. It is not a monetary spending ceiling, and a new page visit has a new budget.
_Avoid_: character limit, quota, spending limit, budget cap

**Floating Translate Button**:
The extension-owned control at the page's bottom-right corner, opening the Inline Translation Section and providing stop and restore actions. Translation starts in the section or through the Inline Translation Shortcut.
_Avoid_: FAB, inline button, page button, widget

**Inline Translation Section**:
The side panel's home for Inline Translation controls, progress, and errors.
_Avoid_: inline panel, panel controls, inline pane

**Inline Translation Shortcut**:
The keyboard shortcut that starts Inline Translation on the current page and opens the side panel to report its progress. Stop and restore actions remain in the two control surfaces.
_Avoid_: hotkey, keybinding, translate command, translate current tab

**Button Visibility**:
The reader's standing choice of when the Floating Translate Button may appear: never, after invoking the extension on a page, or on every ordinary web page.
_Avoid_: auto-show, always-on, auto-inject

**Inline Translation Authorization**:
The time-limited permission to start Inline Translation on a page, granted by a deliberate reader gesture through the extension.
_Avoid_: inline consent, activeTab grant

## Runtime

**worker**:
An instance of the extension’s background logic with its own event handlers and in-memory state.
_Avoid_: service worker (the MV3 runtime that hosts the instance)

**platform**:
The set of capabilities a caller supplies to a **worker**.
_Avoid_: runtime environment, global environment
