// `npm run test:e2e [-- playwright args]`: runs the suite in headed Chromium under xvfb when there is no display
// (screen-sharing needs a real, non-headless capture source). E2E_HEADLESS=1 forces --headless=new instead.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const args = ["playwright", "test", "-c", "e2e", ...process.argv.slice(2)];
const hasXvfb = spawnSync("sh", ["-c", "command -v xvfb-run"]).status === 0;
const useXvfb = !process.env.DISPLAY && hasXvfb && process.env.E2E_HEADLESS !== "1";
const [cmd, argv] = useXvfb ? ["xvfb-run", ["-a", "-s", "-screen 0 1280x800x24", "npx", ...args]] : ["npx", args];
const root = fileURLToPath(new URL("..", import.meta.url));
const result = spawnSync(cmd, argv, { cwd: root, stdio: "inherit", env: { PLAYWRIGHT_BROWSERS_PATH: "/opt/pw-browsers", ...process.env } });
process.exit(result.status ?? 1);
