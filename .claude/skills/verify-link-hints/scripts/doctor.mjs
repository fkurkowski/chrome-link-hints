#!/usr/bin/env node
// Answers "is this checkout worth driving?": Chrome for Testing starts, the extension loads from the working tree, its service worker answers, and its content script is injected into a served fixture. Changes nothing outside its own throwaway profile and evidence folder.
import path from "node:path";
import { launch, timestamp, EVIDENCE_ROOT, REPO } from "./harness.mjs";

const evidenceDir = path.join(EVIDENCE_ROOT, `${timestamp()}-doctor`);
const report = {};
let h;
try {
  h = await launch({ evidenceDir });
  report.chrome = await h.browser.version();
  report.extensionId = h.extensionId;
  const worker = await h.worker();
  report.manifest = await worker.evaluate(() => {
    const { name, version, manifest_version } = chrome.runtime.getManifest();
    return { name, version, manifest_version };
  });
  report.contentScriptInjected = await h.goto("/basic.html");
  report.exceptions = h.log.filter((l) => l.kind === "exception");
} catch (error) {
  report.error = error.message;
} finally {
  await h?.close();
}
report.ok = Boolean(report.manifest && report.contentScriptInjected && !report.error && report.exceptions.length === 0);
report.evidence = path.relative(REPO, evidenceDir);
console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);
