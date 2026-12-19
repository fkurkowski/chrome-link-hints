// Opens links in a new background tab, next to the tab that asked for it.
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== "openInNewTab" || !sender.tab) return;
  chrome.tabs.create({
    url: message.url,
    active: false,
    index: sender.tab.index + 1,
    openerTabId: sender.tab.id,
  });
});
