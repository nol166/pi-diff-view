import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..");
const localPkg = join(repoRoot, "node_modules/@earendil-works/pi-coding-agent/package.json");

let parentURL;
if (existsSync(localPkg)) {
  parentURL = pathToFileURL(localPkg).href;
} else {
  const version = readFileSync(join(homedir(), ".pi/agent/install/current-version"), "utf8").trim();
  const release = join(homedir(), ".pi/agent/install/releases", version);
  parentURL = pathToFileURL(join(release, "node_modules/@earendil-works/pi-coding-agent/package.json")).href;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@earendil-works/")) {
      return nextResolve(specifier, { ...context, parentURL });
    }
    return nextResolve(specifier, context);
  },
});
