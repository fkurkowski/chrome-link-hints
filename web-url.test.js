const test = require("node:test");
const assert = require("node:assert/strict");
const { webUrl } = require("./web-url.js");

test("http and https URLs pass, normalized", () => {
  assert.equal(webUrl("http://example.com"), "http://example.com/");
  assert.equal(webUrl("HTTPS://Example.com/a b"), "https://example.com/a%20b");
});

test("every other scheme, and anything that isn't a URL, is refused", () => {
  for (const href of [
    "chrome://version/",
    "chrome-extension://abcdefghijklmnop/page.html",
    "file:///etc/hostname",
    "data:text/html,hi",
    "view-source:https://example.com/",
    "javascript:void 0",
    "about:blank",
    "blob:https://example.com/1",
    "ftp://example.com/",
    "not a url",
    "",
  ]) {
    assert.equal(webUrl(href), null, href);
  }
});
