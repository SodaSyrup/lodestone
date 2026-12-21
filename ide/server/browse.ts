import { statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve, sep } from "node:path";

function startDirectory(path: unknown) {
  if (typeof path === "string" && path.trim() && !path.includes("\0")) {
    try {
      const directory = resolve(path);
      const stats = statSync(directory);
      if (stats.isDirectory()) return directory;
      if (stats.isFile()) return dirname(directory);
    } catch {}
  }
  return homedir();
}

const appleScript = `
on run argv
  set startFolder to POSIX file (item 1 of argv) as alias
  set dialogTitle to item 2 of argv
  try
    if item 3 of argv is "directory" then
      set selection to choose folder with prompt dialogTitle default location startFolder
    else if item 3 of argv is "jar" then
      set selection to choose file with prompt dialogTitle default location startFolder of type {"jar"}
    else
      set selection to choose file with prompt dialogTitle default location startFolder
    end if
    return POSIX path of selection
  on error number -128
    return ""
  end try
end run
`;

const windowsScript = `
$ErrorActionPreference = 'Stop'
try {
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
  Add-Type -AssemblyName System.Windows.Forms
  if ($env:LODESTONE_BROWSE_KIND -eq 'directory') {
    $dialog = [System.Windows.Forms.FolderBrowserDialog]::new()
    $dialog.Description = $env:LODESTONE_BROWSE_TITLE
    $dialog.SelectedPath = $env:LODESTONE_BROWSE_START
    $dialog.ShowNewFolderButton = $false
    if ($dialog.ShowDialog() -ne 'OK') { exit 1 }
    [Console]::WriteLine($dialog.SelectedPath)
  } else {
    $dialog = [System.Windows.Forms.OpenFileDialog]::new()
    $dialog.Title = $env:LODESTONE_BROWSE_TITLE
    $dialog.InitialDirectory = $env:LODESTONE_BROWSE_START
    if ($env:LODESTONE_BROWSE_KIND -eq 'jar') {
      $dialog.Filter = 'JAR files (*.jar)|*.jar'
    }
    if ($dialog.ShowDialog() -ne 'OK') { exit 1 }
    [Console]::WriteLine($dialog.FileName)
  }
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 2
}
`;

export async function browsePath(body: Record<string, unknown>) {
  const { kind } = body;
  if (kind !== "directory" && kind !== "jar" && kind !== "file") {
    return Response.json({ error: 'Picker kind must be "directory", "jar", or "file".' }, { status: 400 });
  }

  const startDir = startDirectory(body.startPath);
  const title = typeof body.title === "string" && !body.title.includes("\0") && body.title.trim()
    ? body.title.trim()
    : kind === "directory" ? "Select a directory" : kind === "jar" ? "Select a client JAR" : "Select a file";

  let cmd: string[] | undefined;
  let env: typeof process.env | undefined;
  if (process.platform === "linux") {
    const kdialog = Bun.which("kdialog");
    const zenity = Bun.which("zenity");
    if (kdialog) {
      cmd = kind === "directory"
        ? [kdialog, "--getexistingdirectory", startDir, "--title", title]
        : [kdialog, "--getopenfilename", startDir, ...(kind === "jar" ? ["*.jar|JAR files"] : []), "--title", title];
    } else if (zenity) {
      const directory = startDir.endsWith(sep) ? startDir : startDir + sep;
      const selection = kind === "directory" ? ["--directory"] : kind === "jar" ? ["--file-filter=JAR files | *.jar"] : [];
      cmd = [zenity, "--file-selection", ...selection, `--filename=${directory}`, `--title=${title}`];
    }
  } else if (process.platform === "darwin") {
    const osascript = Bun.which("osascript");
    if (osascript) cmd = [osascript, "-e", appleScript, startDir, title, kind];
  } else if (process.platform === "win32") {
    const powershell = Bun.which("powershell.exe");
    if (powershell) {
      cmd = [powershell, "-NoProfile", "-STA", "-Command", windowsScript];
      env = {
        ...process.env,
        LODESTONE_BROWSE_KIND: kind,
        LODESTONE_BROWSE_TITLE: title,
        LODESTONE_BROWSE_START: startDir,
      };
    }
  }

  if (!cmd) {
    const error = process.platform === "linux"
      ? "No native picker found. Install kdialog or zenity."
      : "No native picker found for this system.";
    return Response.json({ error }, { status: 501 });
  }

  const picker = Bun.spawn(cmd, { env, stdout: "pipe", stderr: "ignore" });
  const [output, exitCode] = await Promise.all([new Response(picker.stdout).text(), picker.exited]);
  if (exitCode === 1) return Response.json({ path: null, cancelled: true });
  if (exitCode !== 0) {
    return Response.json({ error: "Could not open the native picker." }, { status: 500 });
  }

  const path = output.replace(/\r?\n$/, "") || null;
  return Response.json({ path, cancelled: path === null });
}
