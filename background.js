// Opens links in new tabs and relays hint messages between the frames of a tab.
//
// Relayed messages are stamped with the sending frame's id (`from`), so the receiver can answer it. Only this extension's own content scripts can post into this channel, and they start sessions only on trusted user input, so a web page can't forge what arrives. The worker doesn't check which frame may send what; each frame does (see content.js).

chrome.runtime.onMessage.addListener((message, sender) => {
  const tabId = sender.tab?.id;
  if (tabId === undefined) return;
  switch (message?.type) {
    case "openInNewTab": {
      // tabs.create runs with extension privilege and would open chrome://, file:// and other URLs a page can't, so only web URLs pass.
      const url = URL.parse(message.url);
      if (url?.protocol !== "http:" && url?.protocol !== "https:") break;
      chrome.tabs
        .create({ url: url.href, active: false, index: sender.tab.index + 1, openerTabId: tabId })
        .catch(() => {});
      break;
    }
    case "broadcast":
      chrome.tabs.sendMessage(tabId, { ...message.payload, from: sender.frameId }).catch(() => {});
      break;
    case "sendTo":
      chrome.tabs
        .sendMessage(tabId, { ...message.payload, from: sender.frameId }, { frameId: message.frameId })
        .catch(() => {});
      break;
  }
});

// The controller of a hint session on a page with frames holds a port open while the session lasts. Chrome closes it when that frame is removed or navigates, which the frame can't report itself, so the other frames are told to close their hints. A session that ended normally gets a second, harmless `hide`.
chrome.runtime.onConnect.addListener((port) => {
  const tabId = port.sender?.tab?.id;
  if (port.name !== "session" || tabId === undefined) return;
  let session;
  port.onMessage.addListener((message) => {
    session = message?.session;
  });
  port.onDisconnect.addListener(() => {
    if (session) chrome.tabs.sendMessage(tabId, { type: "hide", session, from: port.sender.frameId }).catch(() => {});
  });
});
