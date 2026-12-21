import { useEffect, useState, type ReactNode } from "react";
import type { AssetSetupStatus, DetectedMinecraftJar } from "@lodestone/protocol";
import { postJson } from "./api";
import { BrowseButton } from "./browse-button";
import { getJson } from "./compare";
import "./setup-gate.css";

const sources: Record<DetectedMinecraftJar["source"], string> = {
  prism: "Prism Launcher", minecraft: "Minecraft Launcher", custom: "Custom",
};

export function SetupGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AssetSetupStatus>();
  const [attempt, setAttempt] = useState(0);
  const [path, setPath] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void getJson<AssetSetupStatus>("/api/assets/status", controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      setStatus(next);
      setPath(next.minecraftJarPath ?? "");
      setError(next.error ?? "");
    }).catch((failure: Error) => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [attempt]);

  async function configure(minecraftJarPath: string) {
    setBusy(true);
    setError("");
    try {
      setStatus(await postJson<AssetSetupStatus>("/api/assets/jar", { minecraftJarPath }));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (status?.configured && status.valid) return children;
  return <main className="asset-setup">
    <section className="asset-setup-panel" aria-labelledby="asset-setup-title">
      <h1 id="asset-setup-title">Lodestone</h1>
      <p>Select a local Minecraft client JAR to load game textures and assets.</p>
      {!status && !error && <p role="status">Looking for client JARs…</p>}
      {!status && error && <button onClick={() => { setError(""); setAttempt(attempt + 1); }}>Retry</button>}
      {status && <fieldset disabled={busy}>
        <h2>Auto-Detected Client JARs</h2>
        {status.detectedJars.length === 0 && <p>No client JARs found.</p>}
        <div className="asset-setup-jars">
          {status.detectedJars.map((jar) => <button key={jar.path} disabled={!jar.valid}
            onClick={() => { setPath(jar.path); void configure(jar.path); }}>
            <strong>{jar.version}</strong>
            <span className="asset-source">{sources[jar.source]}</span>
            {!jar.valid && <span>Invalid JAR</span>}
            <code>{jar.path}</code>
          </button>)}
        </div>
        <form onSubmit={(event) => { event.preventDefault(); void configure(path); }}>
          <label htmlFor="client-jar">Client JAR path</label>
          <div className="asset-setup-input">
            <div className="path-input">
              <input id="client-jar" value={path} onChange={(event) => setPath(event.target.value)} />
              <BrowseButton kind="jar" title="Minecraft client JAR" startPath={path} onSelect={setPath} onError={setError} />
            </div>
            <button type="submit" disabled={!path.trim()}>Use Client JAR</button>
          </div>
        </form>
      </fieldset>}
      {error && <p className="pack-error" role="alert">{error}</p>}
      {busy && <p role="status">Checking client JAR…</p>}
    </section>
  </main>;
}
