// Simple motion transfer: one character replaces the main person in the video.
// workflows/simple.api.json (the swap) and workflows/mask.api.json (the mask check) are exported
// with the hat fix (and the swap with No lip-sync) enabled; each request prunes what it does not use.

export type ApiNode = { class_type: string; inputs: Record<string, unknown>; _meta?: { title?: string } };
export type ApiGraph = Record<string, ApiNode>;

export const RESOLUTIONS = ["480p", "576p", "736p", "768p", "1080p"] as const;
export type Preset = (typeof RESOLUTIONS)[number];
export type Size = { width: number; height: number };
// A preset is the short edge and keeps the source shape; a custom size is the exact canvas.
export type Resolution = Preset | Size;
export const CUSTOM_SIZE = { min: 256, max: 2048, step: 32 };

// Canvas the Swap Plan makes for a source of this size, as its plan_clips does.
export function canvasSize(width: number, height: number, preset: Preset) {
  const scale = parseInt(preset) / Math.min(width, height);
  return [width, height].map((side) => Math.max(32, Math.round((side * scale) / 32) * 32));
}

// A custom size scales and centre-crops the source frames before anything reads them, so SAM, the masks,
// the motion reference and the generation share that shape; the Production Plan alone would crop the frames but stretch the mask.
export function setResolution(graph: ApiGraph, plan: string, video: string, resolution: Resolution) {
  if (typeof resolution === "string") {
    graph[plan].inputs.resolution = resolution;
    return;
  }
  cropSource(graph, video, resolution);
  graph[plan].inputs.short_edge = Math.min(resolution.width, resolution.height);
}

// Also for Find people, whose SAM must see the same frames as the montage render.
export function cropSource(graph: ApiGraph, video: string, size: Size) {
  for (const node of Object.values(graph)) {
    for (const [name, value] of Object.entries(node.inputs)) if (isLink(value) && value[0] === video && value[1] === 0) node.inputs[name] = ["custom_size", 0];
  }
  graph.custom_size = { class_type: "ImageScale", inputs: { image: [video, 0], upscale_method: "bilinear", width: size.width, height: size.height, crop: "center" }, _meta: { title: "Custom size (centre crop)" } };
}

export const CLIP_SECONDS = { min: 2.5, max: 15, default: 6 };
export const MAX_SEED = 0xffffffff;

// Edit-mask grow in pixels at SAM's 1008 px canvas. Motion comes from the tight mannequin either way.
export const MARGINS = { tight: 20, normal: 40, loose: 60 } as const;
export type Margin = keyof typeof MARGINS;

// Long edge of the grey-mannequin motion reference H3 follows. H3 itself caps reference videos at 768x1344.
export const MOTION_SIZES = [512, 768, 1376] as const;
export type MotionSize = (typeof MOTION_SIZES)[number];

// Part of the source video to use, in seconds; length 0 runs to the end. VHS cuts the soundtrack to the same part.
export type Section = { start: number; length: number };
export const MIN_SECTION_SECONDS = 2;

export function setSection(graph: ApiGraph, video: string, section: Section) {
  // every export loads the video at force_rate 24
  graph[video].inputs.skip_first_frames = Math.round(section.start * 24);
  graph[video].inputs.frame_load_cap = Math.round(section.length * 24);
}

export const DEFAULT_TARGET = "person";

// Blur inside the faces H3 sees with No lip-sync, as a share of the face height; 0.05 is the export's.
export const FACE_BLURS = [0.05, 0.02, 0.01] as const;
export type FaceBlur = (typeof FACE_BLURS)[number];

// A clip's own description and the second, within the part used, the clip starts at; "" leaves it to the describer.
export type ShotText = { start: number; text: string };

// The first person or animal word decides: "person riding a horse" is a person, "cat on a man's lap" a cat.
const PERSON = "person|people|man|men|woman|women|boy|girl|guy|lady|human|child|children|kid";
const ANIMAL = "animal|pet|creature|cat|kitten|kitty|dog|puppy|horse|pony|foal|donkey|cow|calf|bull|pig|piglet|sheep|lamb|goat|rabbit|bunny|hamster|guinea pig|"
  + "mouse|rat|squirrel|fox|wolf|bear|panda|koala|lion|tiger|leopard|cheetah|panther|monkey|chimpanzee|gorilla|ape|elephant|giraffe|zebra|deer|camel|llama|alpaca|"
  + "kangaroo|otter|raccoon|hedgehog|ferret|bird|parrot|chicken|hen|rooster|duck|goose|owl|eagle|penguin|fish|shark|dolphin|whale|seal|frog|turtle|tortoise|lizard|snake|dinosaur|dragon";
const SUBJECT = new RegExp(`\\b(?:(${PERSON})|(${ANIMAL}))(?:e?s)?\\b`, "i");

// The animal SAM's target names, "" for a person or a word not listed here.
export function animalIn(target: string) {
  return target.match(SUBJECT)?.[2]?.toLowerCase() ?? "";
}

export type SimpleSettings = {
  role: string; // who the character replaces, "" to let the describer name the main person
  resolution: Resolution;
  motion: MotionSize;
  hatFix: boolean;
  noLipSync: boolean; // the people do not sing along: H3 hears silence, sees their faces and is told nobody sings
  margin: Margin;
  target: string; // what SAM tracks; the biggest one is replaced ("person", "cat", ...)
  seed: number;
  clipSeconds: number;
  look?: string; // how the character looks, instead of the describer's sentence
  shots?: ShotText[]; // every clip the page lists, with the ones left to the describer empty
  faceBlur?: FaceBlur;
};

type MaskNodes = { target: string; hat: string[]; growMask: string; peopleMask: string };

// Node ids in workflows/simple.api.json.
export const NODES = {
  picture: "2",
  shrinkPicture: "3",
  describePicture: "4",
  video: "5",
  plan: "11",
  describer: "13",
  target: "24",
  loopStart: "28",
  current: "29",
  motion: "32",
  clipFrames: "34",
  peopleMask: "39",
  mannequin: "41",
  growMask: "42",
  clipShots: "43",
  describeClip: "44",
  fillShots: "45",
  faces: "69",
  loopEnd: "66",
  final: "67",
  hat: ["47", "48", "49", "50", "51", "52"],
};

// Node ids in workflows/mask.api.json.
export const MASK_NODES = {
  video: "1",
  target: "3",
  peopleMask: "7",
  growMask: "9",
  hat: ["10", "11", "12", "13", "19", "20"],
};

export function isLink(value: unknown): value is [string, number] {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && typeof value[1] === "number";
}

function maskSettings(source: ApiGraph, hatFix: boolean, margin: Margin, target: string, nodes: MaskNodes): ApiGraph {
  const graph: ApiGraph = structuredClone(source);
  graph[nodes.target].inputs.text = target;
  graph[nodes.growMask].inputs.expand = MARGINS[margin];
  if (!hatFix) {
    for (const id of nodes.hat) delete graph[id];
    graph[nodes.growMask].inputs.mask = [nodes.peopleMask, 0];
  }
  for (const [id, node] of Object.entries(graph)) {
    for (const [name, value] of Object.entries(node.inputs)) {
      if (isLink(value) && !graph[value[0]]) throw new Error(`Node ${id}.${name} still links to removed node ${value[0]}.`);
    }
  }
  return graph;
}

// The No lip-sync nodes, titled the same in every swap export (workflows/build/oneclick_*_build.js).
const MUTE = /^Mute the (clip|reference) audio H3 hears$/;
const NO_LIP_SYNC = /^(No lip-sync in the prompt|SAM: faces|SAM 3\.1 track faces|Faces \(shown on the mannequins?\))$/;

// No lip-sync off: the nodes go, H3 hears the soundtrack again and the mannequins get no faces.
export function dropNoLipSync(graph: ApiGraph) {
  const through = new Map<string, unknown>();
  for (const [id, node] of Object.entries(graph)) {
    const title = node._meta?.title ?? "";
    if (MUTE.test(title)) through.set(id, node.inputs.audio);
    else if (NO_LIP_SYNC.test(title)) through.set(id, undefined);
  }
  for (const id of through.keys()) delete graph[id];
  for (const [id, node] of Object.entries(graph)) {
    for (const [name, value] of Object.entries(node.inputs)) {
      if (!isLink(value) || !through.has(value[0])) continue;
      if (through.get(value[0])) node.inputs[name] = through.get(value[0]);
      else if (["no_lip_sync", "faces", "face_size"].includes(name)) delete node.inputs[name];
      else throw new Error(`Node ${id}.${name} still links to removed node ${value[0]}.`);
    }
  }
}

// Every motion reference resize in a swap export, including One pass per person's pass 2. The Swap Plan's run name
// (which picks the saved clips a rerun resumes from) does not know the size, so other sizes get their own run.
export function setMotionSize(graph: ApiGraph, size: MotionSize) {
  const nodes = Object.values(graph).filter((node) => node.class_type === "ImageScaleToMaxDimension" && /motion reference/i.test(node._meta?.title ?? ""));
  if (!nodes.length) throw new Error("Expected a motion reference resize in the workflow.");
  for (const node of nodes) node.inputs.largest_size = size;
  if (size === MOTION_SIZES[0]) return;
  suffixRunName(graph, "motion_run_name", `_motion${size}`, "Run name for this motion reference size");
}

// FNV-1a, for run names.
export function textHash(text: string) {
  let hash = 14695981039346656037n;
  for (const char of text) hash = BigInt.asUintN(64, (hash ^ BigInt(char.codePointAt(0)!)) * 1099511628211n);
  return hash.toString(16);
}

// Settings the Swap Plan's run name does not know get their own run, so a rerun never resumes from clips made without them.
export function suffixRunName(graph: ApiGraph, id: string, suffix: string, title: string) {
  const plans = Object.values(graph).filter((node) => node.class_type === "MiniMaxH3ChainPlanModern");
  if (plans.length !== 1) throw new Error(`Expected one Production Plan node in the workflow, found ${plans.length}.`);
  graph[id] = { class_type: "StringConcatenate", inputs: { string_a: plans[0].inputs.run_name, string_b: suffix, delimiter: "" }, _meta: { title } };
  plans[0].inputs.run_name = [id, 0];
}

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

// H3 Fill Shots keeps only lines that start with "[Shot", so a description becomes one line per shot.
export function shotLines(text: string) {
  const lines = squash(text).replace(/ ?\[shot (\d+)\] ?/gi, "\n[Shot $1] ").trim();
  return lines.startsWith("[Shot ") ? lines : `[Shot 1] ${lines}`;
}

// Hard cuts move the real clips away from the starts the page worked out, so a clip takes the text of the nearest start.
// ComfySwitchNode's inputs are lazy: the describer runs only for clips without a text.
function setShotTexts(graph: ApiGraph, shots: ShotText[]) {
  const sorted = [...shots].sort((a, b) => a.start - b.start);
  const middle = (i: number) => ((sorted[i - 1].start + sorted[i].start) / 2).toFixed(3);
  sorted.forEach(({ text }, i) => {
    if (!text.trim()) return;
    const from = i ? middle(i) : "0";
    const to = i + 1 < sorted.length ? middle(i + 1) : "1000000";
    const n = i + 1;
    graph[`own_shot_${n}_here`] = { class_type: "ComfyMathExpression", inputs: { expression: `a >= ${from} and a < ${to}`, "values.a": [NODES.current, 10] }, _meta: { title: `Own description ${n}: is it this clip's?` } };
    graph[`own_shot_${n}_text`] = { class_type: "PrimitiveStringMultiline", inputs: { value: shotLines(text) }, _meta: { title: `Own description ${n}` } };
    graph[`own_shot_${n}`] = { class_type: "ComfySwitchNode", inputs: { switch: [`own_shot_${n}_here`, 2], on_false: graph[NODES.fillShots].inputs.shots, on_true: [`own_shot_${n}_text`, 0] }, _meta: { title: `Own description ${n} or the describer's` } };
    graph[NODES.fillShots].inputs.shots = [`own_shot_${n}`, 0];
  });
}

const ANIMAL_LOOK = "Describe the main animal or character in this picture for a casting sheet, in one sentence of about 40 words: species, coat colours and which part of the body has which colour, "
  + "markings on the face, eye colour, build, and anything they wear. No preamble, no background.";

// The describers are written for people: they would not say which patch of fur has which colour, and would tell H3 the source animal's coat.
function setAnimal(graph: ApiGraph, animal: string) {
  if (graph[NODES.describePicture]) graph[NODES.describePicture].inputs.prompt = ANIMAL_LOOK;
  if (graph[NODES.faces]) graph[NODES.faces].inputs.text = `${animal} face`;
  const shots = graph[NODES.clipShots].inputs;
  graph.animal_shot_prompt = {
    class_type: "StringReplace",
    inputs: { string: shots.shot_prompt, find: "never mention gender,", replace: "never mention species, breed, coat or fur colour, markings, gender," },
    _meta: { title: "Clip question for an animal" },
  };
  shots.shot_prompt = ["animal_shot_prompt", 0];
}

export function pruneSimple(source: ApiGraph, settings: SimpleSettings): ApiGraph {
  const graph = maskSettings(source, settings.hatFix, settings.margin, settings.target, NODES);
  if (!settings.noLipSync) dropNoLipSync(graph);
  setMotionSize(graph, settings.motion);
  const plan = graph[NODES.plan].inputs;
  setResolution(graph, NODES.plan, NODES.video, settings.resolution);
  plan.seed = settings.seed;
  plan.clip_seconds = settings.clipSeconds;
  plan.roles = squash(settings.role);

  const look = squash(settings.look ?? "");
  if (look) {
    plan.picture_1_text = look;
    delete graph[NODES.describePicture];
    delete graph[NODES.shrinkPicture];
  }
  const animal = animalIn(settings.target);
  if (animal) {
    setAnimal(graph, animal);
    // Blank would take the role from the describer's list of people, which names the source animal by its colour.
    plan.roles ||= `the main ${animal}`;
  }
  const shots = settings.shots?.some((shot) => shot.text.trim()) ? settings.shots : [];
  setShotTexts(graph, shots);
  const faceBlur = settings.noLipSync ? settings.faceBlur ?? FACE_BLURS[0] : FACE_BLURS[0];
  if (settings.noLipSync) graph[NODES.mannequin].inputs.face_blur = faceBlur;
  if (look || animal || shots.length || faceBlur !== FACE_BLURS[0]) {
    suffixRunName(graph, "own_run_name", `_own${textHash(JSON.stringify([look, animal, shots, faceBlur]))}`, "Run name for these descriptions");
  }
  return graph;
}

export function pruneMask(source: ApiGraph, hatFix: boolean, margin: Margin, target: string): ApiGraph {
  return maskSettings(source, hatFix, margin, target, MASK_NODES);
}
