// Show descriptions: only the describer (Qwen) runs, never H3. Two ComfyUI jobs: the first writes the character's look and
// has the Swap Plan split the video, which finds the real clips at hard cuts; the second describes those clips.
// Both are cut from workflows/simple.api.json, so the describer gets the same frames and questions as in a swap.
import { applyDescriber } from "./model.ts";
import { NODES, isLink, pruneSimple, type ApiGraph, type ShotText, type SimpleSettings } from "./simple.ts";

const FPS = 24;
const LOOK = "describe_look";
const PLAN = "describe_plan";
const QUESTION = "describe_question";
const CLIP = /^describe_clip_(\d+)$/;

type Outputs = Record<string, { text?: string[] }>;
const preview = (source: [string, number], title: string) => ({ class_type: "PreviewAny", inputs: { source }, _meta: { title: `OpenJutsu · ${title}` } });

function keepOnly(graph: ApiGraph, outputs: string[]): ApiGraph {
  const keep = new Set<string>();
  const visit = (id: string) => {
    if (keep.has(id)) return;
    keep.add(id);
    for (const value of Object.values(graph[id].inputs)) if (isLink(value)) visit(value[0]);
  };
  outputs.forEach(visit);
  return Object.fromEntries(Object.entries(graph).filter(([id]) => keep.has(id)));
}

export function planGraph(source: ApiGraph, settings: SimpleSettings, describer?: string): ApiGraph {
  const graph = pruneSimple(source, { ...settings, shots: [] });
  applyDescriber(graph, describer);
  if (graph[NODES.describePicture]) graph[LOOK] = preview([NODES.describePicture, 0], "character description");
  graph[PLAN] = preview([NODES.plan, 0], "clip plan");
  graph[QUESTION] = preview(graph[NODES.clipShots].inputs.shot_prompt as [string, number], "clip question");
  // The motion resize does not run here; it is kept for the second job, which reads this one's graph from the history.
  return keepOnly(graph, [LOOK, PLAN, QUESTION, NODES.motion].filter((id) => graph[id]));
}

export const isPlan = (graph: ApiGraph) => graph[PLAN]?.class_type === "PreviewAny" && graph[NODES.video]?.class_type === "VHS_LoadVideo";
export const isClips = (graph: ApiGraph) => Object.keys(graph).some((id) => CLIP.test(id));

export function readLook(outputs: Outputs) {
  return outputs[LOOK]?.text?.[0]?.trim() ?? "";
}

export function clipsGraph(source: ApiGraph, planned: ApiGraph, outputs: Outputs): ApiGraph {
  const question = outputs[QUESTION]?.text?.[0];
  const plan = JSON.parse(outputs[PLAN]?.text?.[0] ?? "null") as { shots: { length: number; context_length?: number }[] } | null;
  if (!question || !plan?.shots?.length) throw new Error("The clip plan is empty.");
  // The text that the planned graph has already made goes in as it is, so the picture and the plan are not read again.
  const graph: ApiGraph = { [NODES.motion]: planned[NODES.motion], [NODES.describer]: planned[NODES.describer] };
  for (const id of [NODES.video, "custom_size"]) if (planned[id]) graph[id] = planned[id];
  let end = 0;
  const clips = plan.shots.map(({ length, context_length: context = 0 }, i) => {
    const [frames, shots, describe, output] = ["frames", "shots", "describe", "clip"].map((name) => `describe_${name}_${i + 1}`);
    const start = end - context;
    end = start + length;
    graph[frames] = { class_type: source[NODES.clipFrames].class_type, inputs: { image: [NODES.motion, 0], batch_index: start, length } };
    graph[shots] = { class_type: source[NODES.clipShots].class_type, inputs: { ...source[NODES.clipShots].inputs, images: [frames, 0], shot_prompt: question } };
    graph[describe] = { class_type: source[NODES.describeClip].class_type, inputs: { ...source[NODES.describeClip].inputs, clip: [NODES.describer, 0], image: [shots, 0], prompt: [shots, 1] } };
    graph[output] = preview([describe, 0], `clip ${i + 1}`);
    return output;
  });
  return keepOnly(graph, clips);
}

export function readClips(graph: ApiGraph, outputs: Outputs): ShotText[] {
  return Object.keys(graph).flatMap((id) => id.match(CLIP)?.[1] ?? []).map(Number).sort((a, b) => a - b).map((n) => ({
    start: Number(graph[`describe_frames_${n}`].inputs.batch_index) / FPS,
    text: outputs[`describe_clip_${n}`]?.text?.[0]?.trim() ?? "",
  }));
}

// The described clips, with the texts already written by hand kept on the clip that starts nearest.
export function mergeShots(written: ShotText[], described: ShotText[]): ShotText[] {
  const own = described.map(() => [] as string[]);
  for (const { start, text } of written) {
    if (!text.trim() || !described.length) continue;
    const distance = described.map((clip) => Math.abs(clip.start - start));
    own[distance.indexOf(Math.min(...distance))].push(text.trim());
  }
  return described.map((clip, i) => (own[i].length ? { ...clip, text: own[i].join(" ") } : clip));
}
