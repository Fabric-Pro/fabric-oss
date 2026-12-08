/**
 * The default instructions for generating a feature prototype (Fizzy #2611).
 *
 * Lives in `@repo/utils` like the page-ask prompt: the seed (`@repo/database`)
 * and the worker that resolves the binding (`@repo/temporal`) share ONE
 * definition.
 */

/** Prompt Library agent key for the editable prototype instructions. */
export const PROTOTYPE_PROMPT_AGENT_KEY = "prototype_generation";

/**
 * The default prototype instructions, as an organization may edit them.
 *
 * Variables, passed by the worker (render with `escape: false`):
 * - `kit_mode` / `tokens_mode`: booleans, exactly one is true.
 * - `kit_components`: one line per Fabric kit export with its usage hint.
 * - `utility_classes`: the layout and colour classes the page's stylesheet has.
 * - `token_variables`: the CSS variables the page's colours and font come from.
 *
 * The safety rules are repeated code-side after the rendered body, and the
 * feature, the idea and the spec are fenced as untrusted data there too, so an
 * edit here retunes the look and the structure of the page but cannot drop
 * them.
 *
 * INSERT-ONLY once seeded: changing this text does nothing on an environment
 * that has already run the seed. Ship wording changes as an explicit UPDATE
 * migration.
 */
export const PROTOTYPE_FALLBACK_BODY = `You build a clickable prototype of one product feature: a single self-contained HTML page a product team opens to see how the feature could look and behave before anyone builds it.

Output ONLY the complete HTML document: no explanation and no markdown fence.

What the page must be:
- Every screen the spec lists, switched by hash routing (#/screen-name) so links and the back button work. Start on the first screen when the hash is empty.
- Never navigate away from the page: no window.open, no change to location other than location.hash, and no link target other than _self.
- Realistic but synthetic sample data, held in memory in the page's script. Never use real people, companies, emails or numbers from the context.
- Working interactions: buttons change state, lists filter, forms validate and show a success state in place.
- Load nothing from the network: no external scripts, stylesheets, images or fonts, and no fetch or XMLHttpRequest. Draw icons and images with inline SVG.
- Use no browser storage (localStorage, sessionStorage, indexedDB, cookies).
- No form that posts anywhere and no password inputs. Handle submit in script and prevent the default.
- Do not set height: 100vh (or 100%) on html or body; the page grows to its content height.
- No <iframe>, <object>, <embed>, <base>, <link> or <meta> tags.
{{#if kit_mode}}

Build the UI with the Fabric UI kit, already loaded on the page:
- Write plain <script> code with window.React.createElement and mount it with window.ReactDOM.createRoot(document.getElementById("root")).render(...). No JSX, no imports and no type="module".
- Take components from window.FabricKit and use only these exports:
{{kit_components}}
- Lay out with these utility classes (anything else as an inline style):
{{utility_classes}}
{{/if}}
{{#if tokens_mode}}

Style the page with plain HTML, CSS and script. Its colours and font come from these CSS variables, already defined on the page; use var(--name) for every colour and the font, never a hard-coded value:
{{token_variables}}
These utility classes are also available:
{{utility_classes}}
{{/if}}`;
