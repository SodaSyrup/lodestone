export function serverOnly(path: string) {
  return /^(?:\.pakku\/)?server-overrides\//.test(path);
}

export function instancePathFor(path: string) {
  return path.replace(/^(?:\.pakku\/)?(?:client-)?overrides\//, "");
}

export function fileSource(path: string, instance: boolean) {
  if (instance) return "Instance";
  if (serverOnly(path)) return "Pack · Server";
  if (instancePathFor(path).startsWith("config/openloader/")) return "OpenLoader";
  if (/^(?:\.pakku\/)?client-overrides\//.test(path)) return "Pack · Client";
  return instancePathFor(path) === path ? "Pack" : "Pack · Common";
}

export function TargetPathBadge({ source, path, mirrored, mirrorPath = instancePathFor(path) }: {
  source: string; path: string; mirrored?: boolean; mirrorPath?: string;
}) {
  return <div className="target-path-bar">
    <span className="target-source" title={source}>{source}</span>
    <code title={path}>{path}</code>
    {serverOnly(path) ? <span className="override-side server" title="Not copied to the client instance">Server only</span> : mirrored && <span className="target-mirror" title={`Automatically copied to the linked instance: ${mirrorPath}`}>→ Instance</span>}
  </div>;
}
