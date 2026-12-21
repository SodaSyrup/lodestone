import { useState } from "react";
import { postJson } from "./api";

export function BrowseButton({ kind, title, startPath, onSelect, onError }: {
  kind: "directory" | "jar" | "file";
  title: string;
  startPath: string;
  onSelect: (path: string) => void;
  onError: (message: string) => void;
}) {
  const [browsing, setBrowsing] = useState(false);

  async function browse() {
    setBrowsing(true);
    onError("");
    try {
      const result = await postJson<{ path: string | null; cancelled: boolean }>("/api/workspace/browse", {
        kind, title, startPath,
      });
      if (result.path !== null) onSelect(result.path);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setBrowsing(false);
    }
  }

  return <button type="button" disabled={browsing} onClick={() => void browse()}
    aria-label={browsing ? `Browsing... ${title}` : `Browse: ${title}`}>
    {browsing ? "Browsing..." : "Browse"}
  </button>;
}
