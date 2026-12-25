import { homedir } from "node:os";
import { join } from "node:path";

const home = homedir();
const roaming = process.env.APPDATA || join(home, "AppData/Roaming");
const local = process.env.LOCALAPPDATA || join(home, "AppData/Local");
const support = join(home, "Library/Application Support");
const share = process.env.XDG_DATA_HOME || join(home, ".local/share");
export const platformPaths = process.platform === "win32" ? {
  prism: [join(roaming, "PrismLauncher")],
  executables: [join(local, "Programs/PrismLauncher/prismlauncher.exe")],
  minecraft: join(roaming, ".minecraft"),
  data: join(local, "Lodestone"),
} : process.platform === "darwin" ? {
  prism: [join(support, "PrismLauncher")],
  executables: ["/Applications/Prism Launcher.app/Contents/MacOS/prismlauncher"],
  minecraft: join(support, "minecraft"),
  data: join(support, "Lodestone"),
} : {
  prism: [join(share, "PrismLauncher"), join(home, ".var/app/org.prismlauncher.PrismLauncher/data/PrismLauncher")],
  executables: ["/usr/bin/prismlauncher", "/usr/local/bin/prismlauncher"],
  minecraft: join(home, ".minecraft"),
  data: join(share, "lodestone"),
};
