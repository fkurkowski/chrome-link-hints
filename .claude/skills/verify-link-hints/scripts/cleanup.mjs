#!/usr/bin/env node
// Tears down what an interrupted run left behind: the Chrome each drive recorded in instance.json, and that Chrome's throwaway profile. A PID is killed only while its command line still names the recorded profile, so a reused PID is never touched. An instance whose runner (the drive.mjs or doctor.mjs process that launched it) is still alive belongs to a run in progress and is skipped, so cleanup never pulls Chrome out from under a running drive. Evidence files are never deleted.
// Linux only: it reads process command lines from /proc, and elsewhere it couldn't tell a live run from a dead one.
// Usage: cleanup.mjs [.verify-evidence/<run>]   (defaults to every run under .verify-evidence/)
import fs from "node:fs/promises";
import path from "node:path";
import { EVIDENCE_ROOT } from "./harness.mjs";

async function instanceFiles(dir) {
  const found = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await instanceFiles(full)));
    else if (entry.name === "instance.json") found.push(full);
  }
  return found;
}

const cmdline = (pid) => fs.readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "");

// A reused PID could belong to anything, so only a live Node process counts as the runner; a wrong guess here only skips a cleanup.
async function runnerAlive(runnerPid) {
  return Boolean(runnerPid) && /(^|\/)node\0/.test(await cmdline(runnerPid));
}

if (!(await fs.stat("/proc/self/cmdline").catch(() => null))) {
  console.error("cleanup.mjs needs /proc (Linux). Elsewhere, close leftover Chrome for Testing windows by hand.");
  process.exit(2);
}

const root = path.resolve(process.argv[2] ?? EVIDENCE_ROOT);
for (const file of await instanceFiles(root)) {
  const { pid, userDataDir, runnerPid } = JSON.parse(await fs.readFile(file, "utf8"));
  if (!pid || !userDataDir) continue;
  if (await runnerAlive(runnerPid)) {
    console.log(`skipped ${path.relative(process.cwd(), file)}: its runner ${runnerPid} is still running`);
    continue;
  }
  if ((await cmdline(pid)).includes(userDataDir)) {
    try {
      process.kill(pid, "SIGKILL");
      console.log(`killed ${pid} (${path.relative(process.cwd(), file)})`);
    } catch {
      // It exited between the check and the kill.
    }
  }
  if (userDataDir.includes("puppeteer_dev_chrome_profile-")) {
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
}
console.log("cleanup done");
