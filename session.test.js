const test = require("node:test");
const assert = require("node:assert/strict");
const { createHintSessions, COLLECT_TIMEOUT_MS, TOP_REPORT_TIMEOUT_MS } = require("./session.js");
const { generateHintLabels, HINT_CHARS } = require("./hints.js");

const names = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}-${i}`);

// Timers fire only when a test advances the clock.
function fakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    setTimeout(fn, ms) {
      timers.set(nextId, { at: now + ms, fn });
      return nextId++;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= until).sort(([, a], [, b]) => a.at - b.at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = until;
    },
  };
}

// A tab whose frames talk through a fake worker. Messages wait in `queue` until the test delivers them, so the test decides when they arrive. Frame 0 is the top frame. A frame spec gives its target names, its child frame count, `silent` for a frame that never runs content scripts, and `slowVisible` for one whose visibility check waits until the test calls `frame.release()`.
function fakeTab(specs) {
  const clock = fakeClock();
  const queue = [];
  const followed = [];
  let sessionCount = 0;
  const frames = specs.map((spec, id) => {
    const frame = { id, targets: [], childFrames: 0, drawn: null, typed: "", watching: false, port: null, scans: 0, ...spec };
    frame.sessions = createHintSessions({
      isTop: id === 0,
      scan: () => {
        frame.scans++;
        return { targets: frame.targets.map((element) => ({ element })), childFrames: frame.childFrames };
      },
      visible: (targets) => (frame.slowVisible ? new Promise((resolve) => (frame.release = () => resolve(targets))) : Promise.resolve(targets)),
      draw: (targets, labels) => {
        frame.drawn = targets.map(({ element }, i) => ({ element, label: labels[i] }));
        frame.typed = "";
      },
      filter: (typed) => (frame.typed = typed),
      erase: () => (frame.drawn = null),
      follow: (element, newTab) => followed.push({ frame: id, element, newTab }),
      send: (message) => queue.push({ from: id, message }),
      connect: () => (frame.port = { postMessage: () => {}, disconnect: () => (frame.port = null) }),
      watch: (on) => (frame.watching = on),
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      labels: generateHintLabels,
      hintChars: HINT_CHARS,
      newId: () => `session-${++sessionCount}`,
    });
    return frame;
  });

  const settle = () => new Promise(setImmediate);

  // Relays queued messages the way background.js does, stamping each with its sender's frame id.
  async function deliver() {
    while (queue.length > 0) {
      const { from, message } = queue.shift();
      const to = message.type === "broadcast" ? frames : message.type === "sendTo" ? [frames[message.frameId]] : [];
      for (const frame of to) if (!frame.silent) frame.sessions.onMessage({ ...message.payload, from });
      await settle();
    }
  }

  // Presses keys in a frame the way content.js does: a key the sessions don't take that is `f` or `F` starts hints.
  function press(frameId, keys) {
    for (const key of keys) {
      const sessions = frames[frameId].sessions;
      if (!sessions.handleKey(key) && (key === "f" || key === "F")) sessions.start(key === "F");
    }
  }

  const labelOf = (element) => frames.flatMap((f) => f.drawn ?? []).find((h) => h.element === element)?.label;
  const shown = () => frames.some((f) => f.drawn);
  return { frames, clock, queue, followed, deliver, settle, press, labelOf, shown };
}

test("a page without frames is hinted and followed without the worker", () => {
  const tab = fakeTab([{ targets: ["a", "b", "c"] }]);
  tab.press(0, "f");
  assert.equal(tab.queue.length, 0);
  assert.deepEqual(tab.frames[0].drawn.map((h) => h.element), ["a", "b", "c"]);
  tab.press(0, tab.labelOf("b"));
  assert.deepEqual(tab.followed, [{ frame: 0, element: "b", newTab: false }]);
  assert.equal(tab.shown(), false);
  assert.equal(tab.frames[0].watching, false);
});

test("Backspace undoes a typed letter and Esc closes the hints", () => {
  const tab = fakeTab([{ targets: names("t", 20) }]);
  tab.press(0, "f");
  const twoLetter = tab.frames[0].drawn.find((h) => h.label.length === 2).label;
  tab.press(0, twoLetter[0]);
  assert.equal(tab.frames[0].typed, twoLetter[0]);
  tab.press(0, ["Backspace"]);
  assert.equal(tab.frames[0].typed, "");
  tab.press(0, ["Escape"]);
  assert.equal(tab.shown(), false);
  assert.equal(tab.frames[0].sessions.handleKey("x"), false);
});

test("frames share one set of labels, and a label is followed only in the frame that drew it", async () => {
  const tab = fakeTab([{ targets: names("top", 10), childFrames: 1 }, { targets: names("child", 10) }]);
  tab.press(0, "F");
  await tab.deliver();
  const labels = tab.frames.flatMap((f) => f.drawn.map((h) => h.label));
  assert.equal(labels.length, 20);
  assert.equal(new Set(labels).size, 20);

  const target = tab.frames[1].drawn.find((h) => h.label.length === 2);
  tab.press(0, target.label[0]);
  await tab.deliver();
  assert.deepEqual(tab.frames.map((f) => f.typed), [target.label[0], target.label[0]]);
  tab.press(0, target.label[1]);
  await tab.deliver();
  assert.deepEqual(tab.followed, [{ frame: 1, element: target.element, newTab: true }]);
  assert.equal(tab.shown(), false);
  assert.deepEqual(tab.frames.map((f) => f.watching), [false, false]);
});

test("waking the worker or walking a large top page doesn't use up the wait for frames", async () => {
  const tab = fakeTab([{ targets: ["top"], childFrames: 1 }, { targets: ["child"] }]);
  tab.press(0, "f");
  tab.clock.advance(TOP_REPORT_TIMEOUT_MS - 1);
  await tab.deliver();
  assert.ok(tab.labelOf("top") && tab.labelOf("child"));
});

test("frames that never report are waited for only briefly once the top frame has reported", async () => {
  const tab = fakeTab([{ targets: ["top"], childFrames: 2 }, { targets: ["child"] }, { silent: true }]);
  tab.press(0, "f");
  await tab.deliver();
  assert.equal(tab.shown(), false);
  tab.clock.advance(COLLECT_TIMEOUT_MS - 1);
  await tab.deliver();
  assert.equal(tab.shown(), false);
  tab.clock.advance(1);
  await tab.deliver();
  assert.ok(tab.labelOf("top") && tab.labelOf("child"));
});

test("frames that never report are named in a debug message once the wait ends", async (t) => {
  const debug = t.mock.method(console, "debug", () => {});
  const tab = fakeTab([{ targets: ["top"], childFrames: 2 }, { targets: ["child"] }, { silent: true }]);
  tab.press(0, "f");
  await tab.deliver();
  tab.clock.advance(COLLECT_TIMEOUT_MS);
  await tab.deliver();
  assert.deepEqual(debug.mock.calls.map((c) => c.arguments), [[`Link Hints: 1 of 3 frames didn't answer within ${COLLECT_TIMEOUT_MS} ms`]]);
});

test("nothing is logged when every frame reports", async (t) => {
  const debug = t.mock.method(console, "debug", () => {});
  const tab = fakeTab([{ targets: ["top"], childFrames: 1 }, { targets: ["child"] }]);
  tab.press(0, "f");
  await tab.deliver();
  assert.ok(tab.labelOf("top") && tab.labelOf("child"));
  assert.equal(debug.mock.callCount(), 0);
});

test("a top frame that never reports is named in a debug message", (t) => {
  const debug = t.mock.method(console, "debug", () => {});
  const tab = fakeTab([{ targets: ["top"], childFrames: 1 }, { targets: ["child"] }]);
  tab.press(0, "f");
  tab.clock.advance(TOP_REPORT_TIMEOUT_MS);
  assert.deepEqual(debug.mock.calls.map((c) => c.arguments), [[`Link Hints: the top frame didn't answer within ${TOP_REPORT_TIMEOUT_MS} ms`]]);
});

test("without a report from the top frame, hints give up and keys reach the page again", () => {
  const tab = fakeTab([{ targets: ["top"], childFrames: 1 }, { targets: ["child"] }]);
  tab.press(0, "f");
  assert.equal(tab.frames[0].sessions.handleKey("x"), true);
  tab.clock.advance(TOP_REPORT_TIMEOUT_MS);
  assert.equal(tab.frames[0].sessions.handleKey("x"), false);
});

test("Esc then f, pressed before the Esc reaches the other frames, opens hints that stay open", async () => {
  const tab = fakeTab([{ targets: ["top"], childFrames: 1 }, { targets: ["child"] }]);
  tab.press(0, "f");
  await tab.deliver();
  tab.press(0, ["Escape", "f"]);
  await tab.deliver();
  assert.ok(tab.labelOf("top") && tab.labelOf("child"));
  tab.press(0, ["Escape"]);
  await tab.deliver();
  assert.equal(tab.shown(), false);
  assert.equal(tab.frames[0].sessions.handleKey("x"), false);
});

test("a label then f, pressed before the follow comes back, follows and opens new hints", async () => {
  const tab = fakeTab([{ targets: ["top"], childFrames: 1 }, { targets: ["child"] }]);
  tab.press(0, "f");
  await tab.deliver();
  tab.press(0, [...tab.labelOf("child"), "f"]);
  await tab.deliver();
  assert.deepEqual(tab.followed, [{ frame: 1, element: "child", newTab: false }]);
  assert.ok(tab.labelOf("top") && tab.labelOf("child"));
});

test("a label typed before labels are handed out is followed once they are", async () => {
  const tab = fakeTab([{ targets: ["top"], childFrames: 1 }, { targets: ["child"] }]);
  tab.press(0, "f");
  await tab.deliver();
  const label = tab.labelOf("child");
  tab.press(0, ["Escape"]);
  await tab.deliver();

  tab.press(0, ["f", ...label]);
  await tab.deliver();
  assert.deepEqual(tab.followed, [{ frame: 1, element: "child", newTab: false }]);
  assert.equal(tab.shown(), false);
});

test("f in another frame replaces the open session, and the old controller stops taking keys", async () => {
  const tab = fakeTab([{ targets: ["top"], childFrames: 1 }, { targets: ["child"] }]);
  tab.press(0, "f");
  await tab.deliver();
  tab.press(1, "f");
  await tab.deliver();
  assert.equal(tab.frames[0].sessions.steering(), false);
  assert.equal(tab.frames[1].sessions.steering(), true);
  tab.press(1, ["Escape"]);
  await tab.deliver();
  assert.equal(tab.shown(), false);
  assert.equal(tab.frames[0].sessions.handleKey("x"), false);
});

test("Esc in a frame that drew no hints closes hints everywhere", async () => {
  const tab = fakeTab([{ targets: ["top"], childFrames: 1 }, { targets: [] }]);
  tab.press(0, "f");
  await tab.deliver();
  assert.equal(tab.frames[1].drawn, null);
  assert.equal(tab.frames[1].sessions.handleKey("Escape"), true);
  await tab.deliver();
  assert.equal(tab.shown(), false);
});

test("only the frame that started a session can hand out labels or follow them", async () => {
  const tab = fakeTab([{ targets: ["top"], childFrames: 2 }, { targets: [] }, { targets: ["child"] }]);
  tab.press(0, "f");
  await tab.deliver();
  // Every frame learns the session id from `collect`, so a frame that didn't start the session knows it too.
  const session = "session-1";
  tab.queue.push({ from: 1, message: { type: "broadcast", payload: { type: "follow", session, label: tab.labelOf("top"), newTab: false } } });
  tab.queue.push({ from: 1, message: { type: "broadcast", payload: { type: "filter", session, typed: "z" } } });
  await tab.deliver();
  assert.deepEqual(tab.followed, []);
  assert.deepEqual(tab.frames.map((f) => f.typed), ["", "", ""]);
  assert.ok(tab.labelOf("top") && tab.labelOf("child"));
});

test("frames close hints on a scroll from the moment they are asked for targets, before they draw", async () => {
  const tab = fakeTab([{ targets: ["top"], childFrames: 2 }, { targets: ["child"] }, { silent: true }]);
  tab.press(0, "f");
  await tab.deliver();
  assert.equal(tab.shown(), false);
  assert.deepEqual(tab.frames.slice(0, 2).map((f) => f.watching), [true, true]);
  tab.frames[1].sessions.dismiss();
  await tab.deliver();
  tab.clock.advance(COLLECT_TIMEOUT_MS);
  await tab.deliver();
  assert.equal(tab.shown(), false);
});

test("a frame still measuring visibility when hints close reports nothing and keeps nothing", async () => {
  const tab = fakeTab([{ targets: ["top"], childFrames: 1 }, { targets: ["child"], slowVisible: true }]);
  tab.press(0, "f");
  await tab.deliver();
  tab.press(0, ["Escape"]);
  await tab.deliver();
  tab.frames[1].release();
  await tab.settle();
  assert.deepEqual(tab.queue, []);
  // A stray `show` for the closed session finds nothing waiting for labels.
  tab.queue.push({ from: 0, message: { type: "sendTo", frameId: 1, payload: { type: "show", session: "session-1", labels: ["s"] } } });
  await tab.deliver();
  assert.equal(tab.shown(), false);
});

test("the frame that starts a session holds the port that closes it if that frame goes away", async () => {
  const tab = fakeTab([{ targets: ["top"], childFrames: 1 }, { targets: ["child"] }]);
  tab.press(1, "f");
  await tab.deliver();
  assert.ok(tab.frames[1].port);
  assert.equal(tab.frames[0].port, null);
  tab.press(1, ["Escape"]);
  await tab.deliver();
  assert.equal(tab.frames[1].port, null);
});

test("the top frame of a page with frames walks it once per press", async () => {
  const tab = fakeTab([{ targets: ["top"], childFrames: 1 }, { targets: ["child"] }]);
  tab.press(0, "f");
  await tab.deliver();
  assert.ok(tab.labelOf("top") && tab.labelOf("child"));
  assert.deepEqual(tab.frames.map((f) => f.scans), [1, 1]);
  assert.ok(tab.frames[0].port);
  tab.press(0, ["Escape", "f"]);
  await tab.deliver();
  assert.ok(tab.labelOf("top") && tab.labelOf("child"));
  assert.deepEqual(tab.frames.map((f) => f.scans), [2, 2]);
});

test("a scroll in the top frame between f and its own collect closes hints instead of drawing them where things were", async () => {
  const tab = fakeTab([{ targets: ["top"], childFrames: 1 }, { targets: ["child"] }]);
  tab.press(0, "f");
  assert.equal(tab.frames[0].watching, true);
  tab.frames[0].sessions.dismiss();
  await tab.deliver();
  tab.clock.advance(TOP_REPORT_TIMEOUT_MS);
  await tab.deliver();
  assert.equal(tab.shown(), false);
  assert.deepEqual(tab.frames.map((f) => f.watching), [false, false]);
  assert.equal(tab.frames[0].sessions.handleKey("x"), false);
});

test("a collect for another session walks the top frame afresh", async () => {
  const tab = fakeTab([{ targets: ["top"], childFrames: 1 }, { targets: ["child"] }]);
  tab.press(0, "f");
  // Frame 1's session arrives in place of the top frame's own collect.
  tab.queue.splice(0, tab.queue.length, { from: 1, message: { type: "broadcast", payload: { type: "collect", session: "other" } } });
  await tab.deliver();
  assert.equal(tab.frames[0].scans, 2);
});
