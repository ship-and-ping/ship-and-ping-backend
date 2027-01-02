const STORAGE_URL = process.env.STORAGE_URL ?? "http://127.0.0.1:4600";

export async function read(name) {
  const response = await fetch(STORAGE_URL + "/" + name, { signal: AbortSignal.timeout(1000) });
  if (!response.ok) throw new Error("storage returned " + response.status);
  return response.json();
}
