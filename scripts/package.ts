import { copyFileSync, cpSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

function run(cmd: string[], cwd = process.cwd()) {
  const result = Bun.spawnSync(cmd, { cwd, stdout: "inherit", stderr: "inherit" });
  if (!result.success) throw new Error(cmd.join(" ") + " failed.");
}

const target = process.argv.find(arg => arg.startsWith("--target="))?.slice(9);
const match = target?.match(/^bun-(linux|windows|darwin)-(x64|arm64)(?:-[a-z0-9]+)*$/);
if (target && !match) throw new Error("Use a Bun target such as --target=bun-linux-x64.");
const os = match?.[1] ?? (process.platform === "win32" ? "windows" : process.platform);
const arch = match?.[2] ?? process.arch;
const name = `lodestone-${os}-${arch}`;
const dist = resolve("dist");
const dir = join(dist, name);
run(["bun", "run", "build"]);
const jars = ["fabric", "neoforge"].map(loader => {
  const folder = `bridge/versions/1.21.1-${loader}/build/libs`;
  const jar = readdirSyncSafe(folder).filter(file => file.startsWith("lodestone_bridge-") &&
    file.endsWith(`+1.21.1-${loader}.jar`)).sort().at(-1);
  if (!jar) throw new Error("Missing " + loader + " bridge JAR. Run ./gradlew build in bridge/.");
  return { folder, jar };
});
function readdirSyncSafe(folder: string) {
  try { return readdirSync(folder); } catch { return []; }
}
rmSync(dir, { recursive: true, force: true });
mkdirSync(join(dir, "bridge"), { recursive: true });
for (const { folder, jar } of jars) copyFileSync(join(folder, jar), join(dir, "bridge", jar));
cpSync("ide/web/dist", join(dir, "web"), { recursive: true });
run(["bun", "build", "--compile", ...(target ? ["--target=" + target] : []), "ide/server/index.ts",
  "--outfile", join(dir, os === "windows" ? "lodestone.exe" : "lodestone")]);
if (os !== "windows") run(["tar", "-czf", name + ".tar.gz", name], dist);
else if (Bun.which("zip")) {
  rmSync(join(dist, name + ".zip"), { force: true });
  run(["zip", "-qr", name + ".zip", name], dist);
} else if (Bun.which("powershell")) {
  run(["powershell", "-NoProfile", "-Command", `Compress-Archive -Force -Path '${name}' -DestinationPath '${name}.zip'`], dist);
} else console.warn("No ZIP tool found. The package folder is ready.");
