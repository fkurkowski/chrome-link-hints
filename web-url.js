// Recognizes web URLs, the only ones `F` opens through the background worker. The worker opens tabs with extension privilege, which reaches chrome://, file://, data:, view-source: and other extensions' pages that a web page can't open.

/** Returns the normalized URL when `href` is an http or https URL, or null. */
function webUrl(href) {
  const url = URL.parse(href);
  return url && (url.protocol === "http:" || url.protocol === "https:") ? url.href : null;
}

if (typeof module !== "undefined") module.exports = { webUrl };
