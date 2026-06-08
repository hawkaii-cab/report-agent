#!/usr/bin/env node
// Cross-platform `npm run deploy` launcher. Windows coworkers get deploy.ps1 (PowerShell);
// Linux/macOS/WSL get deploy.sh (bash). Both scripts do the same thing: deploy the
// daily-report function, then fire one render-only test send to WHATSAPP_TEST_RECIPIENTS.
// Keep the two in sync when either changes.
const { spawnSync } = require("child_process");
const path = require("path");

const isWin = process.platform === "win32";
const cmd = isWin ? "powershell" : "bash";
const args = isWin
  ? ["-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "deploy.ps1")]
  : [path.join(__dirname, "deploy.sh")];

const r = spawnSync(cmd, args, { stdio: "inherit" });
if (r.error) {
  console.error(`failed to launch ${cmd}: ${r.error.message}`);
  process.exit(1);
}
process.exit(r.status ?? 1);
