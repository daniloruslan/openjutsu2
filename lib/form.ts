// Form fields shared by /api/jobs and /api/describe.
import { IMAGE_SIGNATURE, StoredFile, VIDEO_SIGNATURE } from "./http.ts";
import type { ModelFiles } from "./model.ts";
import { checkRedo, type Redo } from "./redo.ts";
import { CLIP_SECONDS, CUSTOM_SIZE, DEFAULT_TARGET, FACE_BLURS, MARGINS, MAX_SEED, MIN_SECTION_SECONDS, MOTION_SIZES, RESOLUTIONS, type FaceBlur, type Margin, type MotionSize, type Preset, type Resolution, type Section, type ShotText, type SimpleSettings } from "./simple.ts";

export const FILE_CHECKS = {
  video: { signature: VIDEO_SIGNATURE, error: "The source must be an MP4, MOV, MKV, WebM or AVI video." },
  finished: { signature: VIDEO_SIGNATURE, error: "The finished video must be an MP4, MOV, MKV, WebM or AVI video." },
  picture: { signature: IMAGE_SIGNATURE, error: "Photos must be PNG, JPEG or WebP images." },
};

export function parseVideo(form: FormData) {
  const video = form.get("video");
  if (!(video instanceof StoredFile) || video.size === 0) throw new Error("Drop a source video.");
  if (!video.type.startsWith("video/") && !/\.(mp4|mov|mkv|webm|avi)$/i.test(video.name)) throw new Error("The source must be a video file.");
  return video;
}

// Without start and length the whole video is used.
export function parseSection(form: FormData): Section {
  const start = Number(form.get("start") ?? 0);
  const length = Number(form.get("length") ?? 0);
  if (!Number.isFinite(start) || !(start >= 0)) throw new Error("The start of the part to use must be 0 s or later.");
  if (!Number.isFinite(length) || !(length === 0 || length >= MIN_SECTION_SECONDS)) throw new Error(`The part to use must be at least ${MIN_SECTION_SECONDS} s long.`);
  return { start, length };
}

export function parseMask(form: FormData) {
  const margin = String(form.get("margin") ?? "normal");
  if (!Object.hasOwn(MARGINS, margin)) throw new Error("Choose a supported mask margin.");
  const target = String(form.get("target") ?? "").replace(/\s+/g, " ").trim().slice(0, 100) || DEFAULT_TARGET;
  return { hatFix: form.get("hat_fix") === "true", margin: margin as Margin, target };
}

export function parsePicture(picture: FormDataEntryValue | null) {
  if (!(picture instanceof StoredFile) || picture.size === 0) throw new Error("Add a character photo.");
  if (!picture.type.startsWith("image/")) throw new Error("The character photo must be an image.");
  return picture;
}

export function parseResolution(form: FormData): Resolution {
  const entry = String(form.get("resolution"));
  const custom = entry.match(/^(\d+)x(\d+)$/);
  const [width, height] = custom ? [custom[1], custom[2]].map((side) => Math.round(Number(side) / CUSTOM_SIZE.step) * CUSTOM_SIZE.step) : [0, 0];
  if (custom ? !(Math.min(width, height) >= CUSTOM_SIZE.min && Math.max(width, height) <= CUSTOM_SIZE.max) : !RESOLUTIONS.includes(entry as Preset)) {
    throw new Error(`Choose a resolution, or a custom size of ${CUSTOM_SIZE.min}-${CUSTOM_SIZE.max} px a side.`);
  }
  return custom ? { width, height } : entry as Preset;
}

export function parseRun(form: FormData) {
  const resolution = parseResolution(form);
  const motion = Number(form.get("motion"));
  if (!MOTION_SIZES.includes(motion as MotionSize)) throw new Error("Choose a supported motion reference size.");
  const seed = Number(form.get("seed"));
  if (!Number.isInteger(seed) || seed < 0 || seed > MAX_SEED) throw new Error(`Seed must be a whole number from 0 to ${MAX_SEED}.`);
  const clipSeconds = Number(form.get("clip_seconds"));
  if (!(clipSeconds >= CLIP_SECONDS.min && clipSeconds <= CLIP_SECONDS.max)) {
    throw new Error(`Clip length must be ${CLIP_SECONDS.min}-${CLIP_SECONDS.max} s.`);
  }

  return { resolution, motion: motion as MotionSize, seed, clipSeconds };
}

export function parseDescriber(form: FormData, available: ModelFiles) {
  if (!form.has("describer")) return undefined;
  const name = String(form.get("describer")).trim();
  if (!available.textEncoders.includes(name)) throw new Error("Choose a visual describer ComfyUI has in models/text_encoders.");
  return name;
}

// The clips the page lists, each with its own description or "".
function parseShots(entry: FormDataEntryValue | null): ShotText[] {
  if (entry === null) return [];
  let shots: ShotText[] = [];
  try {
    shots = JSON.parse(String(entry));
  } catch {}
  if (!Array.isArray(shots) || !shots.length || shots.length > 1000 || !shots.every((s) => Number.isFinite(s?.start) && s.start >= 0 && typeof s.text === "string")) {
    throw new Error("The clip descriptions are not valid. Reload the page and try again.");
  }
  return shots.map(({ start, text }) => ({ start, text: text.slice(0, 4000) }));
}

function parseFaceBlur(form: FormData) {
  const blur = Number(form.get("face_blur") ?? FACE_BLURS[0]);
  if (!FACE_BLURS.includes(blur as FaceBlur)) throw new Error("Choose a supported face detail.");
  return blur as FaceBlur;
}

export function parseRedo(form: FormData) {
  const finished = form.get("finished");
  if (!(finished instanceof StoredFile) || finished.size === 0) throw new Error("Add the finished video.");
  const [from, to, total] = ["redo_from", "redo_to", "redo_total"].map((name) => Number(form.get(name) ?? NaN));
  const redo: Redo = { from, to, total };
  checkRedo(redo);
  return { finished, redo };
}

export function parseSimple(form: FormData) {
  const picture = parsePicture(form.get("picture"));
  const settings: SimpleSettings = { role: String(form.get("role") ?? "").slice(0, 200), noLipSync: form.get("no_lip_sync") === "true", ...parseRun(form), ...parseMask(form),
    look: String(form.get("look") ?? "").slice(0, 2000), shots: parseShots(form.get("shots")), faceBlur: parseFaceBlur(form) };
  return { picture, settings };
}
