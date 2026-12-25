import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { applyModel, DEFAULT_MODEL } from "../lib/model.ts";
import { checkRedo, FINISHED, REDO_RESULT, redoGraph, redoWindow, setRedoSection } from "../lib/redo.ts";
import { isLink, NODES, type ApiGraph, type SimpleSettings } from "../lib/simple.ts";

const source: ApiGraph = JSON.parse(readFileSync(new URL("../workflows/simple.api.json", import.meta.url), "utf8"));
const settings: SimpleSettings = { role: "", resolution: "480p", motion: 512, hatFix: true, noLipSync: true, margin: "normal", target: "person", seed: 7, clipSeconds: 6 };
const linked = (graph: ApiGraph) => Object.values(graph).every((node) => Object.values(node.inputs).every((value) => !isLink(value) || !!graph[value[0]]));

test("every window holds the part on whole frame groups, with finished frames around it", () => {
  // Pixel frames where the video VAE's groups of 1, 4, 4, 4, 4 start.
  const edges = new Set([0]);
  for (let at = 0, i = 0; at < 400; i++) edges.add(at += i % 5 ? 4 : 1);
  for (const total of [73, 90, 141, 200, 345, 339, 1000]) {
    for (let from = 0; from < total - 12; from += 7) for (const size of [12, 48, 102, 240]) {
      const to = from + size;
      if (to > total) continue;
      const w = redoWindow({ from, to, total });
      if (!w) { assert.ok(size + 60 > total || size > 230, `${from}-${to} of ${total}`); continue; }
      assert.equal(w.length % 17, 5);
      assert.ok(w.length >= 73 && w.length <= 345 && w.start >= 0 && w.start + w.length <= total);
      assert.ok(w.from <= from && w.to >= to && w.from >= w.start && w.to <= w.start + w.length);
      assert.ok(from - w.from < 4 && w.to - to < 4);
      assert.ok(edges.has(w.from - w.start) && (edges.has(w.to - w.start)));
      assert.ok(w.start === 0 || w.from - w.start >= 22);
      assert.ok(w.start + w.length === total || w.start + w.length - w.to >= 22);
    }
  }
});

test("parts that are too short, too long, outside the video or without room are refused", () => {
  for (const redo of [{ from: 0, to: 5, total: 300 }, { from: 0, to: 300, total: 400 }, { from: 290, to: 310, total: 300 }, { from: 0.5, to: 40, total: 300 }, { from: NaN, to: 40, total: 300 }, { from: 0, to: 40, total: 60 }, { from: 0, to: 40, total: 20000 }]) {
    assert.throws(() => checkRedo(redo), JSON.stringify(redo));
  }
});

test("the redo is one H3 clip whose target is the finished video and whose result is the whole video", () => {
  const redo = { from: 120, to: 160, total: 339 };
  const w = checkRedo(redo);
  const graph = redoGraph(source, { ...settings, shots: [{ start: 0, text: "They laugh." }] }, redo);
  applyModel(graph, DEFAULT_MODEL);
  setRedoSection(graph, 2, redo);
  assert.ok(linked(graph));
  assert.deepEqual([graph[NODES.video].inputs.skip_first_frames, graph[NODES.video].inputs.frame_load_cap], [48 + w.start, w.length]);
  assert.equal(Math.floor(Number(graph[NODES.plan].inputs.clip_seconds) * 24), w.length);
  assert.deepEqual([graph[FINISHED].inputs.skip_first_frames, graph[FINISHED].inputs.frame_load_cap], [0, 0]);
  assert.deepEqual(graph["55"].inputs.images, ["redo_target", 0]);
  for (const id of ["55", "56"]) assert.deepEqual(graph[id].inputs.mask, ["redo_mask", 0]);
  assert.match(String(graph.redo_prompt.inputs.replace), /^Its first .* seconds and its last .* seconds are already-edited/);
  assert.equal(graph[REDO_RESULT].class_type, "VHS_VideoCombine");
  assert.ok(!Object.values(graph).some((node) => /Chain(LoopEnd|Assemble|SegmentSave|Review)|VAEDecodeAudio/.test(node.class_type)));
  assert.ok(Object.values(graph).some((node) => node.inputs.value === "[Shot 1] They laugh."));
});

test("a part at the start or the end keeps frames on one side only, and a custom size still crops the source", () => {
  const start = redoGraph(source, settings, { from: 0, to: 40, total: 339 });
  assert.ok(!start.redo_keep_before && !start.redo_before_0 && start.redo_keep_after);
  const end = redoGraph(source, { ...settings, resolution: { width: 640, height: 480 } }, { from: 299, to: 339, total: 339 });
  assert.ok(end.redo_keep_before && !end.redo_keep_after && !end.redo_after_0);
  assert.deepEqual(end.custom_size.inputs.image, ["redo_source", 0], "the padded source is cropped");
  assert.ok(linked(start) && linked(end));
});

test("a finished video longer than one slice of ImageFromBatch is put together whole", () => {
  const graph = redoGraph(source, settings, { from: 5000, to: 5048, total: 12000 });
  const slices = Object.keys(graph).filter((id) => /^redo_(before|after)_\d/.test(id)).map((id) => graph[id].inputs);
  assert.deepEqual(slices.map((s) => s.batch_index).slice(0, 2), [0, 4096]);
  assert.ok(slices.every((s) => Number(s.length) <= 4096));
});
