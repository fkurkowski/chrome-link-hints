// The pages the performance run measures, generated on request so their size is set in one place. Each is a page shape that makes a different part of hinting expensive.

const page = (title, body, head = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Link Hints perf: ${title}</title>
<style>body{margin:8px;font:14px/1.4 sans-serif}</style>${head}</head><body>${body}</body></html>`;

const repeat = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join("\n");

/** Path → (search params) → HTML, for the fixture server. */
export const PAGES = {
  // A long article: text with a few links per paragraph, a navigation bar and a form, as most pages users hint on.
  "/perf/article": () =>
    page(
      "article",
      `<nav>${repeat(30, (i) => `<a href="#nav-${i}">Section ${i}</a>`)}</nav>
<main>${repeat(
        200,
        (i) => `<section><h2>Heading ${i}</h2><p>Some <em>text</em> with <a href="#a-${i}">a link</a>, more <strong>text</strong> and <a href="#b-${i}">another link</a>.</p><p>Plain text <span>in a span</span> and <code>code</code>.</p></section>`
      )}</main>
<form><input name="q"> <select><option>One</option></select> <textarea></textarea> <button type="button">Send</button></form>`
    ),

  // Thousands of links, nearly all below the fold, as on a large index or table: each one is a candidate that must be ruled out.
  "/perf/long-list": (q) => page("long list", `<ul>${repeat(Number(q.get("n") ?? 10000), (i) => `<li><a href="#item-${i}">Item ${i}</a></li>`)}</ul>`),

  // Links that fill the viewport, so every candidate is visible, gets a label and is drawn.
  "/perf/dense": (q) =>
    page(
      "dense",
      `<main>${repeat(Number(q.get("n") ?? 500), (i) => `<a id="dense-${i}" href="#dense-${i}">L${i}</a>`)}</main>`,
      "<style>main{display:grid;grid-template-columns:repeat(20,60px);grid-auto-rows:30px}</style>"
    ),

  // Web components with closed shadow roots, each holding a button, which only the extension API can reach.
  "/perf/shadow": (q) =>
    page(
      "shadow",
      `${repeat(Number(q.get("n") ?? 1000), () => "<x-item></x-item>")}
<script>
customElements.define("x-item", class extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "closed" }).innerHTML = "<button type=button>Shadow button</button>";
  }
});
</script>`
    ),

  // Same-origin and cross-origin frames: hints appear only once every frame has answered through the service worker.
  "/perf/frames": () =>
    page(
      "frames",
      `<p>${repeat(20, (i) => `<a href="#top-${i}">Top ${i}</a>`)}</p>
${repeat(3, () => `<iframe src="/frame.html" title="same-origin frame"></iframe>`)}
${repeat(2, () => `<iframe class="cross" title="cross-origin frame"></iframe>`)}
<script>
// 127.0.0.1 and localhost are different sites, so Chrome runs these frames in their own process.
for (const frame of document.querySelectorAll(".cross")) frame.src = \`http://localhost:\${location.port}/frame.html\`;
</script>`,
      "<style>iframe{display:block;width:600px;height:60px}</style>"
    ),

  // A very large document with few clickables: the cost is walking every element.
  "/perf/huge-dom": (q) =>
    page(
      "huge DOM",
      `<p>${repeat(10, (i) => `<a href="#huge-${i}">Link ${i}</a>`)}</p><div>${"<span></span>".repeat(Number(q.get("n") ?? 100000))}</div>`
    ),
};
