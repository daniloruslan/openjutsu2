// Redo a part: makes a few seconds of a finished simple swap again, held to the finished frames before and after.
// One H3 generation covers a window around the part. Its target is the finished video, and the edit mask is black outside
// the part, so H3 keeps those frames and continues from and into them. Only the part then goes into the finished video.
import { NODES, isLink, pruneSimple, type ApiGraph, type SimpleSettings } from "./simple.ts";

const FPS = 24;
export const REDO_FRAMES = { min: 12, max: 288 };
// H3 generates 17n+5 frames; the Swap Plan takes 2.5 to 15 s.
const WINDOW = { min: 73, max: 345 };
const KEEP = 22; // finished frames kept on each side, as the shortest overlap of the Swap Plan
const PAD = 8;
const SLICE = 4096; // the most frames ImageFromBatch returns
const MAX_FRAMES = 16384; // and the last one it can start at

export const FINISHED = "finished_video";
export const REDO_RESULT = "redo_result";

// In frames of the finished video, whose first frame is the first one of the part of the source used.
export type Redo = { from: number; to: number; total: number };
export type RedoWindow = Redo & { start: number; length: number };

// The video VAE packs frames in groups of 1, 4, 4, 4, 4; H3 keeps or regenerates a whole group.
const isEdge = (frame: number) => [0, 1, 5, 9, 13].includes(frame % 17);
function edge(frame: number, step: 1 | -1) {
  while (!isEdge(frame)) frame += step;
  return frame;
}

// The shortest window around the part, with the part widened to whole groups; null when there is none.
export function redoWindow({ from, to, total }: Redo): RedoWindow | null {
  for (let length = WINDOW.min; length <= Math.min(WINDOW.max, total); length += 17) {
    let best: RedoWindow | null = null;
    let score = -Infinity;
    for (let start = Math.max(0, to - length); start <= Math.min(from, total - length); start++) {
      const head = edge(from - start, -1);
      const tail = length - edge(to - start, 1);
      const last = start + length === total;
      if ((start > 0 && head < KEEP) || (!last && tail < KEEP)) continue;
      // least widening first, then the frames kept on both sides evenly
      const widened = length - head - tail - (to - from);
      const next = -1000 * widened + Math.min(start ? head : KEEP * 9, last ? KEEP * 9 : tail);
      if (next > score) [best, score] = [{ from: start + head, to: start + length - tail, total, start, length }, next];
    }
    if (best) return best;
  }
  return null;
}

export function checkRedo(redo: Redo): RedoWindow {
  const { from, to, total } = redo;
  if (![from, to, total].every(Number.isInteger) || from < 0 || to > total) throw new Error("Choose a part inside the finished video.");
  if (to - from < REDO_FRAMES.min || to - from > REDO_FRAMES.max) throw new Error(`The part to redo must be ${REDO_FRAMES.min / FPS}-${REDO_FRAMES.max / FPS} s long.`);
  if (total > MAX_FRAMES) throw new Error("The finished video is too long to redo a part of it.");
  const window = redoWindow(redo);
  if (!window) throw new Error("There is too little finished video around this part. Choose a shorter part, or generate the whole video again.");
  return window;
}

export function redoGraph(source: ApiGraph, settings: SimpleSettings, redo: Redo): ApiGraph {
  const { start, length, from, to, total } = checkRedo(redo);
  // The half frame keeps the Swap Plan's rounding from dropping one; a window this long is always a single clip.
  const graph = pruneSimple(source, { ...settings, clipSeconds: (length + 0.5) / FPS });
  // Trim, save, review and assemble belong to a chain of clips.
  for (const id of ["63", "64", "65", NODES.loopEnd, NODES.final]) delete graph[id];
  const add = (id: string, class_type: string, inputs: Record<string, unknown>, title: string): [string, number] => {
    graph[id] = { class_type, inputs, _meta: { title } };
    return [id, 0];
  };
  // The page knows the frame count only from the duration, so a window at the end may lack a frame or two.
  const padded = (id: string, frames: [string, number], first: number): [string, number] => {
    if (start + length < total) return first || frames[0] === FINISHED ? add(id, "ImageFromBatch", { image: frames, batch_index: first, length }, "Frames around the part") : frames;
    const last = add(`${id}_last`, "ImageFromBatch", { image: frames, batch_index: MAX_FRAMES, length: 1 }, "Last frame");
    const more = add(`${id}_pad`, "RepeatImageBatch", { image: last, amount: PAD }, "Last frame, repeated");
    const cut = add(`${id}_cut`, "ImageFromBatch", { image: frames, batch_index: first, length }, "Frames around the part");
    return add(id, "ImageFromBatch", { image: add(`${id}_joined`, "ImageBatch", { image1: cut, image2: more }, "Padded"), batch_index: 0, length }, "Frames around the part");
  };

  const readers = Object.values(graph).flatMap((node) => Object.entries(node.inputs).filter(([, value]) => isLink(value) && value[0] === NODES.video && value[1] === 0).map(([name]) => [node, name] as const));
  const sourceFrames = padded("redo_source", [NODES.video, 0], 0);
  for (const [node, name] of readers) node.inputs[name] = sourceFrames;

  const finished: [string, number] = [FINISHED, 0];
  graph[FINISHED] = { class_type: "VHS_LoadVideo", inputs: { ...graph[NODES.video].inputs, video: "", skip_first_frames: 0, frame_load_cap: 0 }, _meta: { title: "Finished video" } };
  const target = add("redo_target", "ImageScale", { image: padded("redo_finished", finished, start), upscale_method: "bicubic", width: [NODES.current, 8], height: [NODES.current, 9], crop: "center" }, "Finished video as the target");

  // The person's mask, on the part only.
  const mask = add("redo_mask_image", "MaskToImage", { mask: [NODES.growMask, 0] }, "Mask as frames");
  add("redo_mask_size", "GetImageSize", { image: mask }, "Mask size");
  const black = (side: string, batch_size: number) => add(`redo_keep_${side}`, "EmptyImage", { width: ["redo_mask_size", 0], height: ["redo_mask_size", 1], batch_size, color: 0 }, `Kept frames ${side} the part`);
  const join = (id: string, parts: [string, number][], title: string) => parts.reduce((image1, image2, i) => add(`${id}_${i}`, "ImageBatch", { image1, image2 }, title));
  const masks = join("redo_mask", [
    ...(from > start ? [black("before", from - start)] : []),
    add("redo_mask_part", "ImageFromBatch", { image: mask, batch_index: from - start, length: to - from }, "Mask on the part"),
    ...(to < start + length ? [black("after", start + length - to)] : []),
  ], "Mask on the part only");
  const partMask = add("redo_mask", "ImageToMask", { image: masks, channel: "red" }, "Mask on the part only");
  for (const id of ["53", "55", "56"]) graph[id].inputs.mask = partMask;
  graph["55"].inputs.images = target;

  const seconds = (frames: number) => (frames / FPS).toFixed(3);
  const kept = [...(from > start ? [`first ${seconds(from - start)} seconds`] : []), ...(to < start + length ? [`last ${seconds(start + length - to)} seconds`] : [])];
  if (kept.length) {
    graph["30"].inputs.prompt = add("redo_prompt", "StringReplace", {
      string: [NODES.fillShots, 0], find: "The source performance, camera, cuts,",
      replace: `Its ${kept.join(" and its ")} are already-edited footage kept as it is; the new footage continues it without a visible seam, with the same <Subject 1>. The source performance, camera, cuts,`,
    }, "Clip prompt with the kept frames");
    graph["46"].inputs.source = graph["30"].inputs.prompt;
  }

  add("redo_size", "GetImageSize", { image: finished }, "Finished video size");
  const slices = (side: string, first: number, end: number) => {
    const parts: [string, number][] = [];
    for (let at = first; at < end; at += SLICE) {
      // the last slice runs to the real end
      parts.push(add(`redo_${side}_${parts.length}`, "ImageFromBatch", { image: finished, batch_index: at, length: end === total && end - at <= SLICE ? SLICE : Math.min(SLICE, end - at) }, `Finished video ${side} the part`));
    }
    return parts;
  };
  const made = add("redo_made", "ImageFromBatch", { image: ["61", 0], batch_index: from - start, length: to - from }, "New frames of the part");
  const images = join("redo_video", [
    ...slices("before", 0, from),
    add("redo_part", "ImageScale", { image: made, upscale_method: "bicubic", width: ["redo_size", 0], height: ["redo_size", 1], crop: "center" }, "New part"),
    ...slices("after", to, total),
  ], "New part in the finished video");
  const audio = add("redo_audio", "H3SoundtrackOrSilence", { audio: [FINISHED, 2], video_info: [FINISHED, 3] }, "Finished soundtrack");
  add(REDO_RESULT, "VHS_VideoCombine", {
    images, audio, frame_rate: FPS, loop_count: 0, filename_prefix: "h3_oneclick_swap/redo", format: "video/h264-mp4", pix_fmt: "yuv420p", crf: 16,
    save_metadata: false, trim_to_audio: false, pingpong: false, save_output: true,
  }, "Final Video");

  // What only the chain read (the generated sound) goes too.
  const keep = new Set<string>();
  const visit = (id: string) => {
    if (keep.has(id)) return;
    keep.add(id);
    for (const value of Object.values(graph[id].inputs)) if (isLink(value)) visit(value[0]);
  };
  for (const id of [REDO_RESULT, "46", "54"]) visit(id);
  return Object.fromEntries(Object.entries(graph).filter(([id]) => keep.has(id)));
}

// The part of the source under the window.
export function setRedoSection(graph: ApiGraph, sectionStart: number, redo: Redo) {
  const { start, length } = checkRedo(redo);
  Object.assign(graph[NODES.video].inputs, { skip_first_frames: Math.round(sectionStart * FPS) + start, frame_load_cap: length });
}
