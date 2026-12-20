// Hint sessions: which frame steers, which labels each frame draws, what each key does and when hints close. It has no DOM or extension API code, so it can be tested in Node; content.js supplies those through `env`.
//
// A page without frames is hinted entirely in its own frame. A page with frames is hinted as a whole: the frame where `f` was pressed is the controller, every frame (top page included) collects and draws its own hints, and the controller hands out labels and decides what each key does. Frames talk only through the background worker, which stamps each message with the sending frame's id (`from`). A frame takes labels and keys only from the frame that started its session; any frame of the session may close it.

// How long the controller waits for the other frames once the top frame has reported. Frames where content scripts can't run (other extensions' pages, chrome:// frames) never answer. The wait starts at the top frame's report, not at the key press, so waking a stopped worker and walking a large top page don't use it up.
const COLLECT_TIMEOUT_MS = 150;
// Bounds the wait for the top frame's own report, which needs only the worker; without it a dead worker would leave keys swallowed.
const TOP_REPORT_TIMEOUT_MS = 2000;
// Chrome's frame id for a tab's top frame.
const TOP_FRAME_ID = 0;

/**
 * Creates the session logic for one frame. `env` supplies everything outside it:
 * - `isTop`: whether this is the tab's top frame.
 * - `scan()`: this frame's clickable targets in its own viewport, and how many child frames it contains: `{ targets: [{ element }], childFrames }`.
 * - `visible(targets)`: a promise of the targets that also show on screen, for frames that may be scrolled out of view.
 * - `draw(targets, labels)`, `filter(typed)`, `erase()`: the hint overlay.
 * - `follow(element, newTab)`: acts on the chosen element.
 * - `send(message)`: posts to the background worker.
 * - `connect()`: opens the port the worker closes the session on when this frame goes away, or null.
 * - `watch(on)`: starts or stops closing hints on scroll and resize.
 * - `setTimeout`, `clearTimeout`, `labels(count)`, `hintChars`, `newId()`.
 */
function createHintSessions(env) {
  /** Hints drawn in this frame: { session, hints: [{ label, element }] }. */
  let shown = null;
  /** Targets this frame collected for a session, waiting for their labels: { session, targets }. */
  let pending = null;
  /**
   * Set only in the frame where `f` was pressed: { session, newTab, typed, local, labels, queued, reports, expected, timer, scan }.
   * `labels` is null while frames are still reporting, and keys typed meanwhile wait in `queued`; `local` means no frames are involved. `scan` is the top frame's walk from the key press, kept for its own `collect`.
   */
  let controller = null;
  /**
   * The session this frame takes part in, from its `collect` (or its hints, without frames) until the session closes: { session, from, port }.
   * Every frame of the page joins, hints or not, so input anywhere on the page can close the session. `from` is the frame that started it; `port` is open only in that frame.
   */
  let active = null;

  const broadcast = (payload) => env.send({ type: "broadcast", payload });
  const sendTo = (frameId, payload) => env.send({ type: "sendTo", frameId, payload });

  function showHints(session, targets, labels) {
    hideHints();
    env.draw(targets, labels);
    shown = { session, hints: targets.map(({ element }, i) => ({ label: labels[i], element })) };
    join(session);
  }

  function hideHints() {
    if (!shown) return;
    env.erase();
    shown = null;
  }

  // Watching from the moment the frame joins, not from when it draws, also catches a scroll between collecting targets and drawing them, which would leave hints at stale positions.
  function join(session, from) {
    leave(session);
    if (active) return;
    active = { session, from, port: null };
    env.watch(true);
  }

  // Drops what this frame holds for the sessions `match` accepts: its controller, its hints and the targets waiting for labels.
  function drop(match) {
    if (controller && match(controller.session)) {
      env.clearTimeout(controller.timer);
      controller = null;
    }
    if (pending && match(pending.session)) pending = null;
    if (shown && match(shown.session)) hideHints();
    if (active && match(active.session)) {
      active.port?.disconnect();
      active = null;
      env.watch(false);
    }
  }

  // Drops every session other than `session`, or all of them when it is omitted.
  const leave = (session) => drop((s) => s !== session);
  // Drops only `session`: its messages come back through the worker, after the user may already have started the next one.
  const close = (session) => drop((s) => s === session);

  function followLabel(session, label, newTab) {
    const hint = shown?.session === session ? shown.hints.find((h) => h.label === label) : undefined;
    close(session);
    if (hint) env.follow(hint.element, newTab);
  }

  function start(newTab) {
    const session = env.newId();
    const scan = env.isTop ? env.scan() : null;
    if (scan && scan.childFrames === 0) {
      if (scan.targets.length === 0) return;
      const labels = env.labels(scan.targets.length);
      controller = { session, newTab, typed: "", local: true, labels: labels.map((label) => ({ label })), queued: [] };
      showHints(session, scan.targets, labels);
      return;
    }
    // The top frame's own `collect` reuses this scan, since walking a large page is the slowest part of a key press. Joining now closes hints on a scroll or resize after the walk, which would leave its positions stale.
    if (scan) join(session, TOP_FRAME_ID);
    // Every frame reports, and the top frame always exists, so expect one report plus one per frame each report says it contains.
    controller = { session, newTab, typed: "", local: false, labels: null, queued: [], reports: new Map(), expected: 1, scan };
    controller.timer = env.setTimeout(assignLabels, TOP_REPORT_TIMEOUT_MS);
    broadcast({ type: "collect", session });
  }

  function assignLabels() {
    if (!controller || controller.labels) return;
    env.clearTimeout(controller.timer);
    // A silent frame costs every press the whole wait and is otherwise invisible; debug level keeps this out of the page's console by default.
    if (!controller.reports.has(TOP_FRAME_ID)) console.debug(`Link Hints: the top frame didn't answer within ${TOP_REPORT_TIMEOUT_MS} ms`);
    else if (controller.reports.size < controller.expected) console.debug(`Link Hints: ${controller.expected - controller.reports.size} of ${controller.expected} frames didn't answer within ${COLLECT_TIMEOUT_MS} ms`);
    const frames = [...controller.reports].filter(([, count]) => count > 0).sort(([a], [b]) => a - b);
    const total = frames.reduce((sum, [, count]) => sum + count, 0);
    if (total === 0) {
      end();
      return;
    }
    const labels = env.labels(total);
    controller.labels = [];
    let offset = 0;
    for (const [frameId, count] of frames) {
      const slice = labels.slice(offset, offset + count);
      offset += count;
      controller.labels.push(...slice.map((label) => ({ label, frameId })));
      sendTo(frameId, { type: "show", session: controller.session, labels: slice });
    }
    // Keys typed while frames were reporting; a label can complete and end the session partway.
    for (const key of controller.queued.splice(0)) {
      if (!controller) break;
      typeKey(key);
    }
  }

  // Closes hints everywhere; the controller's own frame hears the broadcast too.
  function end() {
    if (!controller) return;
    const { session, local, timer } = controller;
    env.clearTimeout(timer);
    controller = null;
    if (local) close(session);
    else broadcast({ type: "hide", session });
  }

  function choose(label) {
    const { session, newTab, local } = controller;
    controller = null;
    // Only the frame that drew this label has it, so every frame can get the same message.
    if (local) followLabel(session, label, newTab);
    else broadcast({ type: "follow", session, label, newTab });
  }

  function setTyped(typed) {
    controller.typed = typed;
    if (controller.local) env.filter(typed);
    else broadcast({ type: "filter", session: controller.session, typed });
  }

  // Scroll, resize, clicks and Esc close hints, wherever they happen, including frames that drew none.
  function dismiss() {
    if (controller) end();
    else if (active) broadcast({ type: "hide", session: active.session });
  }

  function typeKey(eventKey) {
    if (eventKey === "Backspace") {
      setTyped(controller.typed.slice(0, -1));
      return;
    }
    const key = eventKey.toLowerCase();
    if (key.length !== 1 || !env.hintChars.includes(key)) return;

    const typed = controller.typed + key;
    const matching = controller.labels.filter((h) => h.label.startsWith(typed));
    if (matching.length === 0) return;
    if (matching.length === 1 && matching[0].label === typed) {
      choose(typed);
      return;
    }
    setTyped(typed);
  }

  /** Handles a key the user pressed; returns whether it belongs to hints, so the page mustn't see it. `f` and `F` outside a session are the caller's to start one. */
  function handleKey(key) {
    if (controller) {
      if (key === "Escape") end();
      // Keys typed before the frames have reported have no labels to match yet, so they wait for them.
      else if (!controller.labels) controller.queued.push(key);
      else typeKey(key);
      return true;
    }
    if (active && key === "Escape") {
      dismiss();
      return true;
    }
    return false;
  }

  async function onMessage(message) {
    switch (message?.type) {
      case "collect": {
        // A new session replaces whatever this frame still holds from an older one.
        if (active?.session !== message.session) join(message.session, message.from);
        const own = controller?.session === message.session ? controller : null;
        if (own && !active.port) {
          active.port = env.connect();
          active.port?.postMessage({ session: message.session });
        }
        const { targets: all, childFrames } = own?.scan ?? env.scan();
        if (own) own.scan = null;
        const targets = await env.visible(all);
        // The session closed while visibility was being measured.
        if (active?.session !== message.session) break;
        if (targets.length > 0) pending = { session: message.session, targets };
        sendTo(message.from, { type: "targets", session: message.session, count: targets.length, childFrames });
        break;
      }
      case "targets":
        if (controller?.session !== message.session || controller.labels) break;
        controller.reports.set(message.from, message.count);
        controller.expected += message.childFrames;
        if (message.from === TOP_FRAME_ID) {
          env.clearTimeout(controller.timer);
          controller.timer = env.setTimeout(assignLabels, COLLECT_TIMEOUT_MS);
        }
        // Until the top frame reports, frames it contains are missing from `expected`.
        if (controller.reports.has(TOP_FRAME_ID) && controller.reports.size >= controller.expected) assignLabels();
        break;
      case "show":
        if (pending?.session === message.session && active?.from === message.from) showHints(message.session, pending.targets, message.labels);
        pending = null;
        break;
      case "filter":
        if (shown?.session === message.session && active?.from === message.from) env.filter(message.typed);
        break;
      case "follow":
        // Every frame of the session leaves it, including frames that drew no hints.
        if (active?.session === message.session && active.from === message.from) followLabel(message.session, message.label, message.newTab);
        break;
      case "hide":
        close(message.session);
        break;
    }
  }

  return {
    start,
    handleKey,
    dismiss,
    onMessage,
    /** Drops everything, for when this content script steps aside. */
    leave: () => leave(),
    /** Whether this frame steers a session, so its keyup and keypress belong to hints too. */
    steering: () => Boolean(controller),
    /** Whether this frame takes part in a session, so a click here closes it. */
    inSession: () => Boolean(controller || shown || active),
  };
}

if (typeof module !== "undefined") module.exports = { createHintSessions, COLLECT_TIMEOUT_MS, TOP_REPORT_TIMEOUT_MS, TOP_FRAME_ID };
