import { resolve } from "node:path";
import {
  BRIDGE_CONNECTION_FILE, PROTOCOL_VERSION,
  type BridgeCommandResult, type BridgeConnection, type BridgeEvent, type ReloadRequest, type Snapshot,
} from "@lodestone/protocol";

const AuthenticatedWebSocket = WebSocket as unknown as new (
  url: string, options: { headers: Record<string, string> },
) => WebSocket;

export class BridgeClient {
  private socket?: WebSocket;
  readonly snapshotId: string;

  private constructor(private readonly connection: BridgeConnection, instancePath: string) {
    this.snapshotId = `live-${Bun.hash(instancePath).toString(16)}`;
  }

  static async fromPath(instancePath: string) {
    const path = resolve(instancePath);
    const connection = await Bun.file(resolve(path, BRIDGE_CONNECTION_FILE)).json() as BridgeConnection;
    if (!connection || !Number.isInteger(connection.port) || connection.port < 1 || connection.port > 65535 ||
      typeof connection.token !== "string" || !connection.token.trim()) {
      throw new Error("Invalid bridge connection file.");
    }
    return new BridgeClient(connection, path);
  }

  get live() {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  private get headers() {
    return { Authorization: `Bearer ${this.connection.token}` };
  }

  private request(path: string, init?: RequestInit, timeout = 10000) {
    return fetch(`http://127.0.0.1:${this.connection.port}${path}`, {
      ...init, headers: { ...this.headers, ...init?.headers }, redirect: "error", signal: AbortSignal.timeout(timeout),
    });
  }

  sameSession(other: BridgeClient) {
    return this.connection.token === other.connection.token;
  }

  async worldHealth() {
    const response = await this.request("/api/health", undefined, 2000);
    if (!response.ok) throw new Error(`Bridge health request failed (${response.status}).`);
    const health = await response.json() as { worldLoaded?: boolean; worldGeneration?: number; ok?: boolean };
    return { loaded: health.worldLoaded ?? (health.ok === true), generation: health.worldGeneration };
  }

  async snapshot(): Promise<Snapshot> {
    const response = await this.request("/api/snapshot", undefined, 90000);
    if (!response.ok) throw new Error(`Bridge snapshot request failed (${response.status}).`);
    const snapshot = await response.json() as Snapshot;
    if (snapshot?.metadata?.protocolVersion !== PROTOCOL_VERSION ||
      typeof snapshot.metadata.capturedAt !== "string" || typeof snapshot.metadata.minecraftVersion !== "string" ||
      !Array.isArray(snapshot.items) || !Array.isArray(snapshot.tags) ||
      !Array.isArray(snapshot.recipes) || !Array.isArray(snapshot.configSpecs)) {
      throw new Error("Unsupported bridge snapshot.");
    }
    return {
      ...snapshot,
      metadata: { ...snapshot.metadata, id: this.snapshotId, frozen: false,
        versionLabel: snapshot.metadata.versionLabel ?? "Live capture" },
    };
  }

  async connect(onEvent: (event: BridgeEvent) => void, onClose: () => void) {
    const socket = new AuthenticatedWebSocket(`ws://127.0.0.1:${this.connection.port}/events`, { headers: this.headers });
    this.socket = socket;
    socket.onmessage = ({ data }) => {
      if (typeof data !== "string") return;
      let event: BridgeEvent;
      try {
        event = JSON.parse(data) as BridgeEvent;
      } catch {
        return;
      }
      if (event && ["world_changed", "reload_started", "reload_finished", "registry_diff", "log_error"].includes(event.type)) {
        onEvent(event);
      }
    };
    socket.onclose = onClose;
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Bridge event stream timed out.")), 5000);
        const finish = (error?: Error) => {
          clearTimeout(timer);
          if (error) reject(error);
          else resolve();
        };
        socket.addEventListener("open", () => finish(), { once: true });
        socket.addEventListener("error", () => finish(new Error("Could not open bridge event stream.")), { once: true });
        socket.addEventListener("close", () => finish(new Error("Bridge event stream closed.")), { once: true });
      });
    } catch (error) {
      this.close();
      throw error;
    }
  }

  close() {
    this.socket?.close();
  }

  async icon(item: string) {
    const response = await this.request(`/api/icon?${new URLSearchParams({ item })}`);
    const type = response.headers.get("Content-Type");
    if (!response.ok || !type || !["image/png", "image/jpeg", "image/webp"].includes(type)) {
      return new Response(null, { status: 404 });
    }
    return new Response(response.body, { headers: { "Content-Type": type } });
  }

  private async action<T>(path: string, body?: object): Promise<T> {
    const response = await this.request(path, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? `Bridge request failed (${response.status}).`);
    return result as T;
  }

  command(command: string): Promise<BridgeCommandResult> {
    return this.action("/api/command", { command });
  }

  quit(): Promise<{ ok: boolean; message?: string }> {
    return this.action("/api/quit");
  }

  async reload(scope: ReloadRequest["scope"]) {
    const request: ReloadRequest = { requestId: crypto.randomUUID(), scope };
    const response = await this.request("/api/reload", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request),
    }, 120000);
    const body = await response.text();
    return { body, status: response.status, type: response.headers.get("Content-Type") };
  }
}
