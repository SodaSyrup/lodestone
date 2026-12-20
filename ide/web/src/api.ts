export async function postJson<T>(path: string, body: object): Promise<T> {
  const response = await fetch(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(result?.error ?? `Request failed (${response.status})`);
  return result as T;
}

