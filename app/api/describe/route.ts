import { openAsBlob } from "node:fs";
import { apiAccess, HttpError, readFormData, validateJobId } from "../../../lib/http.ts";
import { listModels, loadGraph } from "../../../lib/comfy.ts";
import { clipsGraph, isClips, isPlan, planGraph, readClips, readLook } from "../../../lib/describe.ts";
import { comfy, failure, uploadFile } from "../../../lib/direct.ts";
import { FILE_CHECKS, parseDescriber, parseSection, parseSimple, parseVideo } from "../../../lib/form.ts";
import { NODES, setSection, type ApiGraph } from "../../../lib/simple.ts";

export const runtime = "nodejs";

type History = {
  prompt: [number, string, ApiGraph];
  status?: { status_str?: string; messages?: [string, { exception_message?: string }][] };
  outputs?: Record<string, { text?: string[] }>;
};

async function history(id: string) {
  validateJobId(id);
  const item: History | undefined = (await (await comfy(`/history/${encodeURIComponent(id)}`)).json())[id];
  if (!item) return null;
  const graph = item.prompt?.[2] ?? {};
  if (!isPlan(graph) && !isClips(graph)) throw new HttpError(404, "This is not a description job.");
  if (item.status?.status_str === "error") {
    const reason = item.status.messages?.find(([type]) => type === "execution_error")?.[1]?.exception_message?.trim();
    throw new HttpError(422, `ComfyUI could not write the descriptions${reason ? `: ${reason.slice(0, 300)}` : ". Check its console."}`);
  }
  return { graph, outputs: item.outputs ?? {} };
}

async function queue(graph: ApiGraph) {
  const result = await (await comfy("/prompt", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompt: graph }) })).json();
  return Response.json({ id: result.prompt_id }, { status: 202 });
}

const extension = (name: string, allowed: RegExp) => {
  const found = name.match(allowed)?.[0].toLowerCase();
  if (!found) throw new HttpError(400, "Choose an MP4, MOV, MKV, WebM or AVI video and a PNG, JPEG or WebP photo.");
  return found;
};

let uploading = false;

// The form of a simple swap plans the clips; { plan: <that job's id> } then describes them.
export async function POST(request: Request) {
  const denied = apiAccess(request);
  if (denied) return denied;
  if (request.headers.get("Content-Type")?.startsWith("application/json")) {
    try {
      const { plan } = await request.json().catch(() => ({}));
      if (typeof plan !== "string") throw new HttpError(400, "Plan the clips first.");
      const item = await history(plan);
      if (!item || !isPlan(item.graph)) throw new HttpError(409, "The clip plan is not ready.");
      return await queue(clipsGraph(await loadGraph("simple"), item.graph, item.outputs));
    } catch (error) {
      return failure(error);
    }
  }
  if (uploading) return Response.json({ error: "Another description request is in progress. Try again shortly." }, { status: 429 });
  uploading = true;
  let upload: Awaited<ReturnType<typeof readFormData>> | undefined;
  try {
    upload = await readFormData(request, FILE_CHECKS);
    let parsed;
    try {
      const { form } = upload;
      parsed = { video: parseVideo(form), section: parseSection(form), ...parseSimple(form) };
    } catch (error) {
      throw new HttpError(400, (error as Error).message);
    }
    const { video, picture, section, settings } = parsed;
    const available = await listModels();
    let describer: string | undefined;
    try { describer = parseDescriber(upload.form, available); } catch (error) { throw new HttpError(400, (error as Error).message); }
    const videoType = extension(video.name, /\.(mp4|mov|mkv|webm|avi)$/i);
    const pictureType = extension(picture.name, /\.(png|jpe?g|webp)$/i);
    const graph = planGraph(await loadGraph("simple"), settings, describer);
    setSection(graph, NODES.video, section);
    graph[NODES.video].inputs.video = await uploadFile(await openAsBlob(video.path), videoType, "describe");
    graph[NODES.picture].inputs.image = await uploadFile(await openAsBlob(picture.path), pictureType, "describe");
    return await queue(graph);
  } catch (error) {
    return failure(error);
  } finally {
    await upload?.dispose();
    uploading = false;
  }
}

export async function GET(request: Request) {
  const denied = apiAccess(request);
  if (denied) return denied;
  try {
    const id = new URL(request.url).searchParams.get("id") ?? "";
    const item = await history(id);
    if (!item) {
      const { queue_running, queue_pending } = await (await comfy("/queue")).json();
      // A job that ends between the two requests is in the history on the next one.
      if (![...queue_running, ...queue_pending].some((entry: unknown[]) => entry[1] === id) && !(await history(id))) {
        throw new HttpError(404, "This job was removed or ComfyUI restarted. Show the descriptions again.");
      }
      return Response.json({ status: "processing" });
    }
    return Response.json(isClips(item.graph) ? { status: "ready", shots: readClips(item.graph, item.outputs) } : { status: "ready", look: readLook(item.outputs) });
  } catch (error) {
    return failure(error);
  }
}
