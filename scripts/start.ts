import { spawn } from "node:child_process";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const prod = process.argv.includes("--production");
const children = [
  spawn(process.execPath, ["--experimental-strip-types", "server/main.ts"], {
    stdio: "inherit",
  }),
  spawn(
    process.execPath,
    [
      require.resolve("next/dist/bin/next"),
      prod ? "start" : "dev",
      "--hostname",
      "0.0.0.0",
    ],
    { stdio: "inherit" },
  ),
];
let stopping = false;
function stop(code: number) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
  process.exitCode = code;
}
children.forEach((child) => child.on("exit", (code) => stop(code ?? 1)));
process.on("SIGTERM", () => stop(0));
process.on("SIGINT", () => stop(0));
