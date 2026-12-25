import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { GET, POST } from "../app/api/describe/route.ts";
import { mergeShots } from "../lib/describe.ts";
import { DEFAULT_DESCRIBER } from "../lib/model.ts";
import { isLink, type ApiGraph } from "../lib/simple.ts";

const prompts: ApiGraph[] = [];
let history: Record<string, unknown> = {};
let calls = 0, uploads = 0, queued = false;
const server = createServer(async (request, response) => {
  calls++;
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  let data: unknown = history;
  const node = request.url!.match(/^\/object_info\/(\w+)$/)?.[1];
  if (node) {
    const input = { UNETLoader: "unet_name", LoraLoaderModelOnly: "lora_name", CLIPLoader: "clip_name", VAELoader: "vae_name" }[node]!;
    data = { [node]: { input: { required: { [input]: [[DEFAULT_DESCRIBER]] } } } };
  } else if (request.url === "/upload/image") data = { name: `upload-${++uploads}`, subfolder: "" };
  else if (request.url === "/prompt") data = { prompt_id: `job-${prompts.push(JSON.parse(Buffer.concat(chunks).toString()).prompt)}` };
  else if (request.url === "/queue") data = { queue_running: queued ? [[0, "job-1"]] : [], queue_pending: [] };
  response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(data));
});
server.listen(0, "127.0.0.1"); await once(server, "listening");
process.env.COMFYUI_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
delete process.env.OPENJUTSU_PASSWORD;
test.after(() => { server.closeAllConnections(); server.close(); });

const url = "http://127.0.0.1:3000/api/describe";
function form(extra: Record<string, string> = {}) {
  const form = new FormData();
  form.set("video", new File([new Uint8Array([0, 0, 0, 0x18]), "ftypisom"], "clip.mp4", { type: "video/mp4" }));
  form.set("picture", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], "cat.png", { type: "image/png" }));
  for (const [name, value] of Object.entries({ target: "person", role: "", resolution: "480p", motion: "768", seed: "0", clip_seconds: "6", start: "1", length: "10", describer: DEFAULT_DESCRIBER, ...extra })) form.set(name, value);
  return form;
}
const post = (body: FormData) => POST(new Request(url, { method: "POST", body }));
const next = (plan: unknown) => POST(new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ plan }) }));
const get = (id: string) => GET(new Request(`${url}?id=${id}`));
const types = (graph: ApiGraph) => new Set(Object.values(graph).map((node) => node.class_type));
const linked = (graph: ApiGraph) => Object.values(graph).every((node) => Object.values(node.inputs).every((value) => !isLink(value) || !!graph[value[0]]));
const HEAVY = ["UNETLoader", "VAELoader", "KSamplerSelect", "SAM3_VideoTrack", "CheckpointLoaderSimple", "MiniMaxH3ChainLoopStart", "SamplerCustomAdvanced", "MiniMaxH3ChainAssemble"];
const light = (graph: ApiGraph) => linked(graph) && HEAVY.every((type) => !types(graph).has(type));
const PLAN = JSON.stringify({ shots: [{ length: 141 }, { length: 90, context_length: 39 }, { length: 73, context_length: 0 }] });
const planned = () => ({ "job-1": { prompt: [0, "job-1", prompts[0]], status: { status_str: "success" }, outputs: {
  describe_look: { text: [" Black-and-white cat. "] }, describe_plan: { text: [PLAN] }, describe_question: { text: ["Describe. {SHOT_TABLE}"] } } } });

test("descriptions refuse foreign origins, bad ids and bad forms before contacting ComfyUI", async () => {
  assert.equal((await POST(new Request(url, { method: "POST", headers: { Origin: "https://other.test" } }))).status, 403);
  assert.equal((await get("../x")).status, 400);
  assert.equal((await next(5)).status, 400);
  assert.equal((await post(form({ clip_seconds: "99" }))).status, 400);
  assert.equal(calls, 0);
});

test("the first job runs only the describer and the Swap Plan on the chosen part", async () => {
  assert.equal((await post(form())).status, 202);
  const graph = prompts[0];
  assert.ok(light(graph), [...types(graph)].join(", "));
  assert.deepEqual([graph["5"].inputs.video, graph["5"].inputs.skip_first_frames, graph["5"].inputs.frame_load_cap, graph["2"].inputs.image], ["upload-1", 24, 240, "upload-2"]);
  assert.deepEqual(graph.describe_look.inputs.source, ["4", 0]);
  assert.deepEqual(graph.describe_question.inputs.source, ["11", 4]);
});

test("the second job describes the clips the plan really has, at the motion size of the swap", async () => {
  queued = true;
  assert.deepEqual(await (await get("job-1")).json(), { status: "processing" });
  assert.equal((await next("job-1")).status, 409);
  queued = false;
  assert.equal((await get("job-1")).status, 404);

  history = planned();
  assert.deepEqual(await (await get("job-1")).json(), { status: "ready", look: "Black-and-white cat." });
  assert.equal((await next("job-1")).status, 202);
  const graph = prompts[1];
  assert.ok(light(graph));
  assert.ok(!types(graph).has("H3OneClickSwapPlan"));
  assert.equal(graph["32"].inputs.largest_size, 768);
  assert.deepEqual([1, 2, 3].map((n) => [graph[`describe_frames_${n}`].inputs.batch_index, graph[`describe_frames_${n}`].inputs.length]), [[0, 141], [102, 90], [192, 73]]);
  assert.equal(graph.describe_shots_2.inputs.shot_prompt, "Describe. {SHOT_TABLE}");

  history = { "job-2": { prompt: [0, "job-2", graph], status: { status_str: "success" }, outputs: Object.fromEntries([1, 2, 3].map((n) => [`describe_clip_${n}`, { text: [`[Shot 1] ${n}`] }])) } };
  assert.deepEqual(await (await get("job-2")).json(), { status: "ready", shots: [{ start: 0, text: "[Shot 1] 1" }, { start: 4.25, text: "[Shot 1] 2" }, { start: 8, text: "[Shot 1] 3" }] });
});

test("a written look skips the photo, and an animal and a custom size carry over to the clips", async () => {
  prompts.length = 0;
  await post(form({ look: "A tabby.", target: "cat", resolution: "640x480" }));
  assert.deepEqual([prompts[0]["4"], prompts[0].describe_look], [undefined, undefined]);
  assert.equal(prompts[0][(prompts[0].describe_question.inputs.source as [string, number])[0]].class_type, "StringReplace");
  history = planned();
  await next("job-1");
  assert.deepEqual(prompts[1]["32"].inputs.image, ["custom_size", 0]);
  assert.ok(light(prompts[1]));
});

test("a failed job says why, and other jobs are not read", async () => {
  history = { "job-1": { prompt: [0, "job-1", prompts[0]], status: { status_str: "error", messages: [["execution_start", {}], ["execution_error", { exception_message: "Out of memory\n" }]] } } };
  const response = await get("job-1");
  assert.deepEqual([response.status, (await response.json()).error], [422, "ComfyUI could not write the descriptions: Out of memory"]);
  history = { "job-1": { prompt: [0, "job-1", { "1": { class_type: "LoadImage", inputs: {} } }] } };
  assert.equal((await get("job-1")).status, 404);
});

test("written texts stay, on the clip that starts nearest", () => {
  const described = [{ start: 0, text: "a" }, { start: 5, text: "b" }, { start: 8, text: "c" }];
  assert.deepEqual(mergeShots([{ start: 0, text: " " }, { start: 4.25, text: "mine" }], described), [described[0], { start: 5, text: "mine" }, described[2]]);
  assert.deepEqual(mergeShots([], described), described);
});
