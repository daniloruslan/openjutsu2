import { pruneAdvanced, type AdvancedSettings } from "./advanced.ts";
import { comfyUi } from "./comfy.ts";
import { pruneColor, type ColorSettings } from "./color.ts";
import { pruneFace, type FaceSettings } from "./face.ts";
import { applyDescriber, applyModel, type ModelSettings } from "./model.ts";
import { PEOPLE_NODES, pruneMontage, type Review } from "./montage.ts";
import { pruneObject, type ObjectSettings } from "./object.ts";
import { redoGraph, type Redo } from "./redo.ts";
import { cropSource, pruneMask, pruneSimple, type ApiGraph, type Margin, type Resolution, type SimpleSettings } from "./simple.ts";

export type SetupRequest =
  | { kind: "simple"; settings: SimpleSettings; model: ModelSettings; redo?: Redo }
  | { kind: "advanced" | "advanced_maxq"; settings: AdvancedSettings; pictures: number; model: ModelSettings }
  | { kind: "object"; settings: ObjectSettings; picture: boolean; model: ModelSettings }
  | { kind: "face"; settings: FaceSettings; model: ModelSettings }
  | { kind: "color"; settings: ColorSettings }
  | { kind: "mask"; hatFix: boolean; margin: Margin; target: string }
  | { kind: "people"; resolution: Resolution; describer?: string }
  | { kind: "fit"; resolution: Resolution }
  | { kind: "montage"; settings: AdvancedSettings; pictures: number; review: Review | null; model: ModelSettings };

// Why a pack's nodes are not there, when ComfyUI's log or ComfyUI-Manager tells; reason is the import error.
export type PackState = "missing" | "failed" | "outdated" | "disabled";

export type SetupResult = {
  ok: boolean;
  error?: string;
  packs: { name: string; url: string; nodes: string[]; state?: PackState; reason?: string }[];
  models: { name: string; folder: string }[];
};

type NodeInfo = { input?: { required?: Record<string, unknown[]>; optional?: Record<string, unknown[]> } };
export type NodeRegistry = Record<string, NodeInfo>;

const PACKS = [
  { name: "ComfyUI-Spectrum-MiniMax-H3", url: "https://github.com/xmarre/ComfyUI-Spectrum-MiniMax-H3", nodes: ["SpectrumApplyMiniMaxH3"] },
  { name: "ComfyUI-MiniMaxH3-Context-Loop (0.7.3+)", url: "https://github.com/ethanfel/ComfyUI-MiniMaxH3-Context-Loop", nodes: ["MiniMaxH3GenerationProfile", "MiniMaxH3SourceTimeline", "MiniMaxH3ChainPlanModern", "MiniMaxH3ChainLoopStart", "MiniMaxH3ChainCurrent", "MiniMaxH3ChainContext", "MiniMaxH3ChainSegmentSave", "MiniMaxH3ChainReview", "MiniMaxH3ChainLoopEnd", "MiniMaxH3ChainAssemble", "MiniMaxH3ContexLoopMaskSlice", "MiniMaxH3ContexMaskedTarget", "MiniMaxH3ContexMaskGridPreview", "MiniMaxH3LoopTrim"] },
  { name: "comfyui-h3-oneclick-swap", url: "https://github.com/D3voz/comfyui-h3-oneclick-swap", nodes: ["H3OneClickSwapPlan", "H3AdvancedSwapPlan", "H3ObjectSwapPlan", "H3ObjectPlacementMask", "H3AddFitCheck", "H3AddMovingArea", "H3PaintedEditArea", "H3SoundtrackOrSilence", "H3SourceSlice", "H3PeopleMask", "H3GreyMannequins", "H3ClipShots", "H3FillShots", "H3TrackCrops", "H3TrackRoles", "H3RoleMask", "H3SubjectPrompt", "H3MontagePeople", "H3MontageTracks", "H3MontagePicks", "H3MontagePlan", "H3MontagePass", "H3FaceChunks", "H3FaceJoin"] },
  { name: "ComfyUI-Fantastic-MiniMaxH3-PromptBuilder", url: "https://github.com/Adudeguyman/ComfyUI-Fantastic-MiniMaxH3-PromptBuilder", nodes: ["MiniMaxH3FantasticVideoEditLatent"] },
  { name: "ComfyUI-KJNodes", url: "https://github.com/kijai/ComfyUI-KJNodes", nodes: ["GrowMaskWithBlur", "ImageAndMaskPreview", "VRAM_Debug"] },
  { name: "ComfyUI-VideoHelperSuite", url: "https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite", nodes: ["VHS_LoadVideo", "VHS_SelectEveryNthImage", "VHS_VideoCombine"] },
  { name: "ComfyUI-H3-FaceRefine", url: "https://github.com/Carasibana/ComfyUI-H3-FaceRefine", nodes: ["H3FaceTrackCrop", "H3FaceMaskSAM", "H3FaceStitch"] },
  { name: "ComfyUI-Impact-Pack", url: "https://github.com/ltdrdata/ComfyUI-Impact-Pack", nodes: ["SAMLoader"] },
  { name: "comfyui-image-detail-contrast", url: "https://github.com/D3voz/comfyui-image-detail-contrast", nodes: ["ImageDetailContrast"] },
  { name: "Orion4D_FXMax", url: "https://github.com/orion4d/Orion4D_FXMax", nodes: ["Orion4D_FXMax_DCTLToneMapper"] },
  { name: "SolarRenderer", url: "https://github.com/Enderfga/SolarRenderer/tree/main/comfyui", nodes: ["SolarRendererModel", "SolarRendererLoraLoader", "SolarRendererConditioning", "SolarRendererSigmas"] },
  { name: "comfyui_controlnet_aux", url: "https://github.com/Fannovel16/comfyui_controlnet_aux", nodes: ["Metric3D-NormalMapPreprocessor"] },
];
const CORE = { name: "ComfyUI (update required)", url: "https://github.com/Comfy-Org/ComfyUI", nodes: [] as string[] };
// Adds no nodes, so it is found by its route instead. Without it, live progress stops when the proxy reconnects.
const WEBSOCKET_FIX = { name: "comfyui-websocket-reconnect-fix", url: "https://github.com/D3voz/comfyui-websocket-reconnect-fix", nodes: [] as string[] };
const PACK_HINT = "Already installed? ComfyUI may be too old for the pack, or the pack failed to load. Update ComfyUI, restart it and check its console for import errors.";
const FAILED_HINT = "Installing a pack that failed to load again does not help: fix the import error shown in ComfyUI's console, usually a missing Python package or an outdated ComfyUI, then restart ComfyUI.";
const MODEL_INPUTS: Record<string, Record<string, string>> = {
  UNETLoader: { unet_name: "diffusion_models" },
  LoraLoaderModelOnly: { lora_name: "loras" },
  CLIPLoader: { clip_name: "text_encoders" },
  VAELoader: { vae_name: "vae" },
  CheckpointLoaderSimple: { ckpt_name: "checkpoints" },
  SAMLoader: { model_name: "sams" },
  H3FaceTrackCrop: { detector: "ultralytics", fallback_detector: "ultralytics" },
};

export function setupGraph(source: ApiGraph, selection: SetupRequest): ApiGraph {
  let graph: ApiGraph;
  if (selection.kind === "simple") graph = selection.redo ? redoGraph(source, selection.settings, selection.redo) : pruneSimple(source, selection.settings);
  else if (selection.kind === "object") graph = pruneObject(source, selection.picture, selection.settings);
  else if (selection.kind === "face") graph = pruneFace(source, selection.settings);
  else if (selection.kind === "color") graph = pruneColor(source, selection.settings);
  else if (selection.kind === "mask") graph = pruneMask(source, selection.hatFix, selection.margin, selection.target);
  else if (selection.kind === "montage") graph = pruneMontage(source, selection.pictures, selection.settings, selection.review);
  else if (selection.kind === "people" || selection.kind === "fit") {
    graph = structuredClone(source);
    if (typeof selection.resolution === "object") cropSource(graph, PEOPLE_NODES.video, selection.resolution);
  } else graph = pruneAdvanced(source, selection.pictures, selection.settings);
  if ("model" in selection) applyModel(graph, selection.model);
  else if (selection.kind === "people") applyDescriber(graph, selection.describer);
  return graph;
}

export function inspectSetup(graph: ApiGraph, registry: NodeRegistry): SetupResult {
  const packs: SetupResult["packs"] = [];
  const models: SetupResult["models"] = [];
  for (const type of new Set(Object.values(graph).map((node) => node.class_type))) {
    if (Object.hasOwn(registry, type)) continue;
    const pack = PACKS.find((p) => p.nodes.includes(type)) ?? CORE;
    let missing = packs.find((p) => p.url === pack.url);
    if (!missing) packs.push(missing = { name: pack.name, url: pack.url, nodes: [] });
    missing.nodes.push(type);
  }
  for (const node of Object.values(graph)) {
    const schema = registry[node.class_type]?.input;
    for (const [input, folder] of Object.entries(MODEL_INPUTS[node.class_type] ?? {})) {
      const name = node.inputs[input];
      const options = (schema?.required?.[input] ?? schema?.optional?.[input])?.[0];
      if (typeof name !== "string" || name === "none" || !Array.isArray(options)) continue;
      const normalized = name.replaceAll("\\", "/");
      if (!options.some((value) => typeof value === "string" && value.replaceAll("\\", "/") === normalized)
        && !models.some((m) => m.name === name && m.folder === folder)) models.push({ name, folder });
    }
  }
  const result: SetupResult = { ok: packs.length === 0 && models.length === 0, packs, models };
  if (packs.some((p) => p.url !== CORE.url)) result.error = PACK_HINT;
  return result;
}

type InstalledPacks = Record<string, { ver?: string; aux_id?: string | null; enabled?: boolean }>;

// ComfyUI registers nothing for a pack whose import failed, so /object_info cannot tell it from one that is not there.
// The start-up lines of ComfyUI's log can, until newer lines push them out; ComfyUI-Manager lists the installed folders.
export function packState(url: string, log: string, installed: InstalledPacks | null): { state?: PackState; reason?: string } {
  const [owner, repo] = new URL(url).pathname.toLowerCase().split("/").slice(1);
  const inFolder = (path: string) => path.trim().toLowerCase().split(/[\\/]/).at(-1)?.replace(/\.git$/, "") === repo;
  const imports = [...log.matchAll(/^.*?\d+\.\d+ seconds( \(IMPORT FAILED\))?: (.+)$/gm)];
  const errors = [...log.matchAll(/Cannot import (.+?) module for custom nodes: (.*)$/gm)];
  const line = imports.find(([, , path]) => inFolder(path));
  const error = errors.find(([, path]) => inFolder(path));
  if (line?.[1] || (error && !line)) return { state: "failed", ...(error?.[2].trim() ? { reason: error[2].trim().slice(0, 300) } : {}) };
  if (line) return { state: "outdated" };
  const folder = Object.entries(installed ?? {}).find(([name, pack]) => inFolder(name) || pack.aux_id?.toLowerCase() === `${owner}/${repo}`)?.[1];
  if (folder) return { state: folder.enabled === false ? "disabled" : "failed" };
  return installed || (imports.length && /Import times for custom nodes:/.test(log)) ? { state: "missing" } : {};
}

// Both sources are optional: ComfyUI calls its log route internal, and ComfyUI-Manager may not be there.
async function explainPacks(result: SetupResult, registry: NodeRegistry) {
  const packs = result.packs.filter((pack) => pack.url !== CORE.url);
  if (!packs.length) return;
  const [log, installed] = await Promise.all([
    comfyUi("/internal/logs/raw", 4000).then(({ entries }: { entries: { m: string }[] }) => entries.map((entry) => entry.m).join("").replace(/\x1b\[[\d;]*m/g, ""), () => "").catch(() => ""),
    comfyUi("/customnode/installed", 4000).then((list: InstalledPacks) => {
      const entries = Object.values(list ?? {});
      return entries.length && entries.every((pack) => pack && typeof pack === "object" && ("ver" in pack || "enabled" in pack)) ? list : null;
    }).catch(() => null),
  ]);
  for (const pack of packs) {
    const loaded = PACKS.find((p) => p.url === pack.url)?.nodes.some((node) => Object.hasOwn(registry, node));
    Object.assign(pack, loaded ? { state: "outdated" } : packState(pack.url, log, installed));
  }
  if (packs.every((pack) => pack.state)) delete result.error;
  if (packs.some((pack) => pack.state === "failed")) result.error = FAILED_HINT;
}

// Full /object_info rebuilds every node's info per request and can take over 20 s on large installs; ask only for the graph's nodes.
export async function checkSetup(graph: ApiGraph): Promise<SetupResult> {
  try {
    const types = [...new Set(Object.values(graph).map((node) => node.class_type))];
    const [answers, websocketFix] = await Promise.all([
      Promise.all(types.map((type) => comfyUi(`/object_info/${encodeURIComponent(type)}`, 8000))),
      comfyUi("/websocket_reconnect_fix", 8000).then(() => true, () => false),
    ]);
    if (answers.some((info) => !info || typeof info !== "object" || Array.isArray(info))) throw new Error("Invalid node info");
    const registry: NodeRegistry = Object.assign({}, ...answers);
    const result = inspectSetup(graph, registry);
    if (!websocketFix) Object.assign(result, { ok: false, error: PACK_HINT, packs: [...result.packs, { ...WEBSOCKET_FIX }] });
    await explainPacks(result, registry);
    return result;
  } catch {
    return { ok: false, error: "Could not check ComfyUI. Make sure it is running and COMFYUI_URL points to it, then try again.", packs: [], models: [] };
  }
}
