# Follow a single chain of prose wrappers

Status: accepted on 2026-12-14

[ADR-0012](0012-translate-through-a-sole-generic-div-wrapper.md) limited a Semantic Block to one transparent DIV. A second layout wrapper can leave ownership just as clear as the first. Inline Translation follows a single chain of eligible wrappers within the existing structure limits, keeping the original Semantic Block as the only owner of its prose.

## Ownership

At each descent, the DIV must be the only child apart from whitespace and meet the attribute and visibility rules of ADR-0012. The innermost container can hold the owner's prose and leading or trailing Block Children under [ADR-0011](0011-exclude-block-children-from-own-prose.md). No wrapper becomes a translation unit or a movable Placeholder Token. Application, cache reuse and restoration must respect the entire chain's identity, eligibility and child order. A changed wrapper prevents an overwrite.

For example, in `LI > DIV > DIV > P`, the paragraph owns its text. The list item contributes no work. If the innermost DIV also contains introductory prose before the paragraph, the list item owns that introduction and the paragraph remains independent. Splitting prose across sibling DIVs would require guessing its boundaries. Such ambiguous prose stays in the original and counts as unsupported. The mise recipe layout retains its explicit boundary between prose and terminal output under [ADR-0013](0013-recognize-mise-recipe-layout-explicitly.md).

## Eligibility and reporting

Layout containers without their own prose and control-only UI contribute no progress counts, diagnostics or requests. A lone ordinary link can carry prose. An explicit button may retain its label alongside translatable prose under the existing button rules. BDI preserves its original element and directionality around translated text. Decorative SVGs retain their identity under the Inert Page Node rules. An SVG with accessible content or actions cannot be assumed decorative. These rules apply across sites.

An Unsupported Semantic Block retains its original content. Progress counts it once under `Unsupported`, separately from `Failed`, and explains why the original remains. The same record keeps `runtime.unsupported_block` and contributes to `failedBlocks` under [ADR-0009](0009-model-local-rejections-in-diagnostics-v3.md). Deriving both views from the existing record keeps rescans consistent without introducing a second failure lifecycle.

## Verification scope

The review base is `cc730a8ba8c9cc7da1f7deae903230f80a8b8659`. Synthetic DOM cases will cover candidate discovery, serialization, application, restoration, cache reuse and existing supported structures. Session and progress checks will cover rescans without double counting and a mix of unsupported blocks and request failures. An unbilled browser check on the [reported GitHub issue](https://github.com/cloudflare/security-audit-skill/issues/187) will distinguish eligible prose from controls and ambiguous structures. A page can still contain unsupported prose. Live model calls are outside this scope.
