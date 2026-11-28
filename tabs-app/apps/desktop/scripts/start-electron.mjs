import { execFileSync, spawn } from "node:child_process";
import { join } from "node:path";

import { desktopDir, resolveElectronPath } from "./electron-launcher.mjs";

execFileSync(process.execPath, [join(desktopDir, "scripts/build-apple-speech.mjs")], {
  stdio: "inherit",
});

const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;

const child = spawn(resolveElectronPath(), ["dist-electron/main.js"], {
  stdio: "inherit",
  cwd: desktopDir,
  env: childEnv,
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
