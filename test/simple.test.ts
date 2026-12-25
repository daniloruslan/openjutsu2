import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { clipCount, clipStarts, realClipSeconds } from "../lib/clips.ts";
import { nodeDescriber } from "../lib/progress.ts";
import { MASK_NODES, NODES, animalIn, canvasSize, isLink, pruneMask, pruneSimple, setSection, shotLines, type ApiGraph, type SimpleSettings } from "../lib/simple.ts";

const isLinkTo = (g: ApiGraph, value: unknown, type: string) => Array.isArray(value) && g[value[0] as string]?.class_type === type;
const load = (name: string): ApiGraph => JSON.parse(readFileSync(new URL(`../workflows/${name}.api.json`, import.meta.url), "utf8"));
const graph = load("simple");
const mask = load("mask");
const HAT_TYPES = ["CLIPTextEncode", "SAM3_VideoTrack", "SAM3_TrackToMask", "GrowMaskWithBlur", "MaskComposite", "MaskComposite"];
const settings = (hatFix: boolean, noLipSync = true): SimpleSettings => ({ role: " the  singer ", resolution: "480p", motion: 512, hatFix, noLipSync, margin: "loose", target: "drummer", seed: 7, clipSeconds: 6 });
const byClass = (g: ApiGraph, type: string) => Object.values(g).filter((node) => node.class_type === type);

test("the node ids match the export", () => {
  const types = { picture: "LoadImage", video: "VHS_LoadVideo", plan: "H3OneClickSwapPlan", loopStart: "MiniMaxH3ChainLoopStart", peopleMask: "H3PeopleMask",
    growMask: "GrowMaskWithBlur", loopEnd: "MiniMaxH3ChainLoopEnd", final: "MiniMaxH3ChainAssemble" } as const;
  for (const [key, type] of Object.entries(types)) assert.equal(graph[NODES[key as keyof typeof types]].class_type, type, key);
  assert.deepEqual(NODES.hat.map((id) => graph[id].class_type), HAT_TYPES);
  assert.deepEqual(MASK_NODES.hat.map((id) => mask[id].class_type).sort(), [...HAT_TYPES].sort());
  assert.equal(mask[MASK_NODES.video].class_type, "VHS_LoadVideo");
  for (const [g, id] of [[graph, NODES.target], [mask, MASK_NODES.target]] as const) assert.deepEqual([g[id].class_type, g[id].inputs.text], ["CLIPTextEncode", "person"]);
});

test("without hat fix the hat nodes go and the grow mask reads the people mask", () => {
  const pruned = pruneSimple(graph, settings(false));
  for (const id of NODES.hat) assert.equal(pruned[id], undefined);
  assert.deepEqual(pruned[NODES.growMask].inputs.mask, [NODES.peopleMask, 0]);
  const plan = pruned[NODES.plan].inputs;
  assert.deepEqual([plan.resolution, plan.seed, plan.clip_seconds, plan.roles], ["480p", 7, 6, "the singer"]);
  assert.equal(pruned[NODES.growMask].inputs.expand, 60);
  assert.equal(pruned[NODES.target].inputs.text, "drummer");
  assert.ok(graph[NODES.hat[0]], "the source graph is not modified");
});

test("a custom size crops the source frames to that canvas before anything reads them", () => {
  const frameReaders = (g: ApiGraph, id: string) => Object.values(g).flatMap((node) => Object.values(node.inputs)).filter((v) => isLink(v) && v[0] === id && v[1] === 0).length;
  const pruned = pruneSimple(graph, { ...settings(true), resolution: { width: 1248, height: 736 } });
  assert.deepEqual(pruned.custom_size.inputs, { image: [NODES.video, 0], upscale_method: "bilinear", width: 1248, height: 736, crop: "center" });
  assert.equal(frameReaders(pruned, NODES.video), 1);
  assert.equal(frameReaders(pruned, "custom_size"), frameReaders(graph, NODES.video));
  assert.deepEqual([pruned[NODES.plan].inputs.short_edge, pruned[NODES.video].inputs.audio], [736, graph[NODES.video].inputs.audio]);
  assert.equal(pruneSimple(graph, settings(true)).custom_size, undefined);
  assert.deepEqual(canvasSize(640, 360, "736p"), [1312, 736]);
  assert.deepEqual(canvasSize(1080, 1920, "480p"), [480, 864]);
});

test("a part of the video becomes VHS's skip and frame cap; the whole video keeps 0", () => {
  const pruned = pruneSimple(graph, settings(false));
  setSection(pruned, NODES.video, { start: 3.5, length: 4 });
  assert.deepEqual([pruned[NODES.video].inputs.skip_first_frames, pruned[NODES.video].inputs.frame_load_cap], [84, 96]);
  setSection(pruned, NODES.video, { start: 0, length: 0 });
  assert.deepEqual([pruned[NODES.video].inputs.skip_first_frames, pruned[NODES.video].inputs.frame_load_cap], [0, 0]);
});

test("a bigger motion reference gets its own run name, 512 keeps the plan's", () => {
  const pruned = pruneSimple(graph, { ...settings(false), motion: 768 });
  assert.deepEqual(byClass(pruned, "ImageScaleToMaxDimension").filter((n) => /motion reference/i.test(n._meta?.title ?? "")).map((n) => n.inputs.largest_size), [768]);
  const production = byClass(pruned, "MiniMaxH3ChainPlanModern")[0].inputs.run_name as [string, number];
  assert.deepEqual(pruned[production[0]].inputs, { string_a: [NODES.plan, 3], string_b: "_motion768", delimiter: "" });
  const plain = pruneSimple(graph, settings(false));
  assert.deepEqual(byClass(plain, "MiniMaxH3ChainPlanModern")[0].inputs.run_name, [NODES.plan, 3]);
});

test("with hat fix the full graph is kept", () => {
  const pruned = pruneSimple(graph, settings(true));
  assert.equal(Object.keys(pruned).length, Object.keys(graph).length);
  assert.deepEqual(pruned[NODES.growMask].inputs.mask, [NODES.hat[5], 0]);
});

test("without No lip-sync H3 hears the soundtrack and the mannequin gets no faces", () => {
  const pruned = pruneSimple(graph, settings(true, false));
  assert.equal(Object.keys(pruned).length, Object.keys(graph).length - 6);
  assert.deepEqual(byClass(pruned, "AudioAdjustVolume"), []);
  assert.ok(!Object.values(pruned).some((node) => /faces/.test(node._meta?.title ?? "")));
  const [ref] = byClass(pruned, "MiniMaxH3ReferenceToVideo");
  const [src] = byClass(pruned, "H3SourceSlice");
  const [mannequin] = byClass(pruned, "H3GreyMannequins");
  assert.equal(pruned[(ref.inputs["ref_video_audios.ref_video_audio_0"] as [string, number])[0]].class_type, "MiniMaxH3ChainCurrent");
  assert.equal(pruned[(src.inputs.source_audio as [string, number])[0]].class_type, "TrimAudioDuration");
  assert.ok(!("faces" in mannequin.inputs) && !("face_size" in mannequin.inputs));
  assert.ok(!("no_lip_sync" in pruned[NODES.plan].inputs));
});

test("with No lip-sync H3 hears silence and the plan drops the lip-sync line", () => {
  const pruned = pruneSimple(graph, settings(false, true));
  const [ref] = byClass(pruned, "MiniMaxH3ReferenceToVideo");
  const [src] = byClass(pruned, "H3SourceSlice");
  for (const link of [ref.inputs["ref_video_audios.ref_video_audio_0"], src.inputs.source_audio]) {
    assert.deepEqual(pruned[(link as [string, number])[0]].inputs.volume, -100);
  }
  const flag = pruned[(pruned[NODES.plan].inputs.no_lip_sync as [string, number])[0]];
  assert.deepEqual([flag.class_type, flag.inputs.value], ["PrimitiveBoolean", true]);
  assert.ok(isLinkTo(pruned, byClass(pruned, "H3GreyMannequins")[0].inputs.faces, "H3PeopleMask"));
});

test("node ids map to titles and clip numbers", () => {
  const describe = nodeDescriber(graph);
  assert.deepEqual(describe("4"), { title: "Describe picture 1", classType: "TextGenerate", clip: null });
  assert.equal(describe("60")?.clip, 1);
  assert.equal(describe("66.0.0.60")?.clip, 2);
  assert.equal(describe("66.0.0.Recurse.0.0.60")?.clip, 3);
  assert.equal(describe("66.0.0.Recurse")?.title, "Loop End");
  assert.equal(describe(NODES.final)?.clip, null);
});

test("unknown duration and invalid clip lengths do not enter the planning loop", () => {
  for (const duration of [Infinity, NaN, -1, 0]) {
    assert.equal(clipCount(duration, 6), 0);
    assert.deepEqual(clipStarts(duration, 6), [0]);
  }
  for (const length of [Infinity, NaN, 0, 39 / 24]) assert.equal(clipCount(12, length), 0);
});

test("clip count follows the Swap Plan grid", () => {
  assert.equal(clipCount(6, 6), 1);
  assert.equal(clipCount(16, 6), 4);
  assert.equal(clipCount(30, 6), 7);
  assert.equal(clipCount(10, 15), 1);
});

test("the mask check drops the hat nodes without hat fix", () => {
  const pruned = pruneMask(mask, false, "tight", "dog");
  assert.equal(pruned[MASK_NODES.growMask].inputs.expand, 20);
  assert.equal(pruned[MASK_NODES.target].inputs.text, "dog");
  for (const id of MASK_NODES.hat) assert.equal(pruned[id], undefined);
  assert.deepEqual(pruned[MASK_NODES.growMask].inputs.mask, [MASK_NODES.peopleMask, 0]);
  assert.equal(Object.keys(pruneMask(mask, true, "normal", "person")).length, Object.keys(mask).length);
});

test("clip starts follow the Swap Plan's 39-frame overlap", () => {
  assert.deepEqual(clipStarts(339 / 24, 6), [0, 102, 204]);
});

test("clips match clip_plan for a video without cuts: each is the longest that fits", () => {
  assert.equal(clipCount(107 / 24, 3), 3);
  // the last clip repeats only five frames: the clip before it had just 17 new frames
  assert.deepEqual(clipStarts(107 / 24, 3), [0, 17, 68]);
  assert.deepEqual(clipStarts(16, 6), [0, 102, 204, 306]);
});

const person = (extra: Partial<SimpleSettings> = {}): SimpleSettings => ({ ...settings(true), target: "person", ...extra });
const ownRun = (g: ApiGraph) => g.own_run_name?.inputs.string_b;

test("the node ids of the descriptions match the export", () => {
  const types = { describePicture: "TextGenerate", describer: "CLIPLoader", current: "MiniMaxH3ChainCurrent", motion: "ImageScaleToMaxDimension", clipFrames: "ImageFromBatch",
    mannequin: "H3GreyMannequins", clipShots: "H3ClipShots", describeClip: "TextGenerate", fillShots: "H3FillShots", faces: "CLIPTextEncode" } as const;
  for (const [key, type] of Object.entries(types)) assert.equal(graph[NODES[key as keyof typeof types]].class_type, type, key);
  assert.deepEqual([graph[NODES.faces].inputs.text, graph[NODES.mannequin].inputs.face_blur], ["face", 0.05]);
});

test("empty new fields leave the graph for a person as it was", () => {
  const before = pruneSimple(graph, person());
  assert.deepEqual(pruneSimple(graph, person({ look: "  ", shots: [{ start: 0, text: "" }, { start: 4.25, text: " " }], faceBlur: 0.05 })), before);
  const changed = Object.keys(graph).filter((id) => JSON.stringify(graph[id]) !== JSON.stringify(before[id]));
  assert.deepEqual(changed.sort(), [NODES.plan, NODES.growMask].sort());
  assert.deepEqual(Object.keys(before), Object.keys(graph));
});

test("a written look replaces the photo's describer", () => {
  const pruned = pruneSimple(graph, person({ look: " Black-and-white cat,\n green eyes. " }));
  assert.equal(pruned[NODES.plan].inputs.picture_1_text, "Black-and-white cat, green eyes.");
  assert.deepEqual([pruned[NODES.describePicture], pruned[NODES.shrinkPicture]], [undefined, undefined]);
  assert.match(String(ownRun(pruned)), /^_own[0-9a-f]+$/);
});

test("written clip descriptions are picked by the clip's start and leave the rest to the describer", () => {
  const pruned = pruneSimple(graph, person({ shots: [{ start: 0, text: "<Subject 1> laughs." }, { start: 4.25, text: "" }, { start: 8.5, text: "[Shot 1] They sit." }] }));
  // What reaches H3 Fill Shots for a clip that starts at a, following the switches as ComfyUI does.
  const textAt = (a: number) => {
    let link = pruned[NODES.fillShots].inputs.shots as [string, number];
    while (pruned[link[0]].class_type === "ComfySwitchNode") {
      const { inputs } = pruned[link[0]];
      const here = pruned[(inputs.switch as [string, number])[0]].inputs;
      assert.equal((inputs.switch as [string, number])[1], 2);
      assert.deepEqual(here["values.a"], [NODES.current, 10]);
      const [, from, to] = String(here.expression).match(/^a >= ([\d.]+) and a < ([\d.]+)$/)!;
      link = (a >= Number(from) && a < Number(to) ? inputs.on_true : inputs.on_false) as [string, number];
    }
    return pruned[link[0]].inputs.value ?? link[0];
  };
  assert.deepEqual([0, 2.1, 2.2, 4.25, 6.3, 6.4, 8.5, 500].map(textAt), [
    "[Shot 1] <Subject 1> laughs.", "[Shot 1] <Subject 1> laughs.", NODES.describeClip, NODES.describeClip, NODES.describeClip, "[Shot 1] They sit.", "[Shot 1] They sit.", "[Shot 1] They sit.",
  ]);
});

test("descriptions become one line per shot", () => {
  assert.equal(shotLines("Wide shot.\nThey laugh."), "[Shot 1] Wide shot. They laugh.");
  assert.equal(shotLines("[Shot 1] They sit.\n[shot 2] At 00:01.000, the camera cuts to a close-up."), "[Shot 1] They sit.\n[Shot 2] At 00:01.000, the camera cuts to a close-up.");
});

test("every new field changes the run name, and the same fields keep it", () => {
  const variants: Partial<SimpleSettings>[] = [
    { look: "A cat." }, { look: "A dog." }, { shots: [{ start: 0, text: "A" }] }, { shots: [{ start: 0, text: "B" }] }, { shots: [{ start: 1, text: "A" }] }, { faceBlur: 0.02 }, { faceBlur: 0.01 }, { target: "cat" }, { target: "dog" },
  ];
  const names = variants.map((extra) => ownRun(pruneSimple(graph, person(extra))));
  assert.ok(names.every(Boolean));
  assert.equal(new Set(names).size, variants.length);
  assert.deepEqual(variants.map((extra) => ownRun(pruneSimple(graph, person(extra)))), names);
  assert.equal(ownRun(pruneSimple(graph, person())), undefined);
});

test("an animal gets its own questions, face track and role", () => {
  const pruned = pruneSimple(graph, person({ target: "Black and white Cat", role: "" }));
  assert.match(String(pruned[NODES.describePicture].inputs.prompt), /species, coat colours.*markings on the face, eye colour/);
  assert.equal(pruned[NODES.faces].inputs.text, "cat face");
  assert.equal(pruned[NODES.plan].inputs.roles, "the main cat");
  const link = pruned[NODES.clipShots].inputs.shot_prompt as [string, number];
  assert.deepEqual([pruned[link[0]].class_type, pruned[link[0]].inputs.string], ["StringReplace", [NODES.plan, 4]]);
  assert.match(String(pruned[link[0]].inputs.replace), /breed, coat or fur colour/);
  assert.equal(pruneSimple(graph, person({ target: "cat", noLipSync: false }))[NODES.faces], undefined);
});

test("the first person or animal word in the target decides", () => {
  assert.deepEqual(["person", "the drummer", "person riding a horse", "a man in a cat costume", "cats", "dog on a woman's lap", "Foxes", "catwalk"].map(animalIn), ["", "", "", "", "cat", "dog", "fox", ""]);
});

test("the face detail reaches the mannequin only with No lip-sync", () => {
  assert.equal(pruneSimple(graph, person({ faceBlur: 0.01 }))[NODES.mannequin].inputs.face_blur, 0.01);
  assert.deepEqual(pruneSimple(graph, person({ faceBlur: 0.01, noLipSync: false })), pruneSimple(graph, person({ noLipSync: false })));
});

test("the real clip length is the setting rounded down to 17n+5 frames", () => {
  assert.deepEqual([3, 6].map((s) => realClipSeconds(s) * 24), [56, 141]);
});
