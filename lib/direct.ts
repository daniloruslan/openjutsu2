// Jobs sent to ComfyUI itself (COMFYUI_URL) rather than through the proxy.
import { randomUUID } from "node:crypto";
import { HttpError } from "./http.ts";

// A source video can take minutes over an SSH tunnel.
const UPLOAD_TIMEOUT = 15 * 60_000;

export async function comfy(path: string, init?: RequestInit) {
  const base = (process.env.COMFYUI_URL?.trim() || "http://127.0.0.1:8188").replace(/\/+$/, "");
  const response = await fetch(`${base}${path}`, { ...init, cache: "no-store", redirect: "error", signal: init?.signal ?? AbortSignal.timeout(30_000) });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    const details = Object.values(data?.node_errors ?? {}).flatMap((node) => (node as { errors?: { message: string; details?: string }[] }).errors ?? [])
      .map((error) => `${error.message}${error.details ? `: ${error.details}` : ""}`).join("; ");
    throw new HttpError(502, details || data?.error?.message || `ComfyUI answered with HTTP ${response.status}. Check its console.`);
  }
  return response;
}

export async function uploadFile(blob: Blob, extension: string, kind = "picture") {
  const form = new FormData();
  form.set("image", blob, `openjutsu_${kind}_${randomUUID()}${extension}`);
  form.set("type", "input");
  const asset = await (await comfy("/upload/image", { method: "POST", body: form, signal: AbortSignal.timeout(UPLOAD_TIMEOUT) })).json();
  return asset.subfolder ? `${asset.subfolder}/${asset.name}` : asset.name;
}

export function failure(error: unknown) {
  return Response.json({ error: error instanceof HttpError ? error.message : "Could not reach ComfyUI. Start it locally and try again." }, { status: error instanceof HttpError ? error.status : 502 });
}
