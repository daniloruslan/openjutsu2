"use client";

import { useRef, useState } from "react";
import { checkRedo, REDO_FRAMES, type Redo } from "../lib/redo.ts";
import { MAX_SEED } from "../lib/simple.ts";

export type RedoRequest = Redo & { text: string; seed: number };
const randomSeed = () => Math.floor(Math.random() * MAX_SEED);

// sourceSeconds: length of the part of the source video the finished one was made from.
export function RedoPart({ url, sourceSeconds, busy, onRedo, onBack }: { url: string; sourceSeconds: number; busy: boolean; onRedo: (redo: RedoRequest) => void; onBack: () => void }) {
  const player = useRef<HTMLVideoElement>(null);
  const [total, setTotal] = useState(0);
  const [from, setFrom] = useState(0);
  const [to, setTo] = useState(0);
  const [text, setText] = useState("");
  const [seed, setSeed] = useState(randomSeed);

  function seek(frame: number) {
    if (player.current) player.current.currentTime = frame / 24;
  }
  function choose(start: number, end: number, shown: number) {
    setFrom(start); setTo(end); seek(shown);
  }
  const moveFrom = (frame: number) => choose(Math.max(0, Math.min(frame, total - REDO_FRAMES.min)), Math.min(total, Math.max(to, frame + REDO_FRAMES.min)), frame);
  const moveTo = (frame: number) => choose(Math.max(0, Math.min(from, frame - REDO_FRAMES.min)), Math.min(total, Math.max(frame, REDO_FRAMES.min)), frame);
  const now = () => Math.round((player.current?.currentTime ?? 0) * 24);

  let window = null;
  let problem = "";
  if (total) try { window = checkRedo({ from, to, total }); } catch (error) { problem = (error as Error).message; }
  const seconds = (frames: number) => `${(frames / 24).toFixed(1)} s`;

  return (
    <section className="panel redo">
      <h2>Redo a part</h2>
      <p className="hint">Only this part is generated again, continuing from the finished frames before it and into the ones after it. The rest of the video stays. It uses the photo and the current settings, so keep those the video was made with.</p>
      <video ref={player} src={url} controls muted playsInline onLoadedMetadata={(event) => {
        const frames = Math.round(Math.min(event.currentTarget.duration, sourceSeconds) * 24);
        if (!Number.isFinite(frames)) return;
        setTotal(frames); setFrom(0); setTo(Math.min(frames, 48));
      }} />
      {(["Start", "End"] as const).map((side) => {
        const value = side === "Start" ? from : to;
        const move = side === "Start" ? moveFrom : moveTo;
        return (
          <div className="setting" key={side}>
            <span>{side} <small>{seconds(value)}</small></span>
            <div className="row">
              <input type="range" aria-label={`${side} of the part to redo`} min={0} max={total} step={1} value={value} onChange={(event) => move(Number(event.target.value))} />
              <button className="secondary" onClick={() => move(now())}>Use current frame</button>
            </div>
          </div>
        );
      })}
      <label>
        <span>What happens in this part <small>Optional. Empty: the visual describer writes it.</small></span>
        <textarea rows={2} maxLength={4000} value={text} placeholder="e.g. <Subject 1> laughs with an open mouth, eyes narrowed, then looks to the left." onChange={(event) => setText(event.target.value)} />
      </label>
      <div className="setting">
        <span>Seed <small>A new one gives a new take.</small></span>
        <div className="seed">
          <input type="number" aria-label="Seed of the part" min={0} max={MAX_SEED} value={seed} onChange={(event) => setSeed(Math.min(MAX_SEED, Math.max(0, Math.floor(Number(event.target.value) || 0))))} />
          <button onClick={() => setSeed(randomSeed())} aria-label="Random seed">🎲</button>
        </div>
      </div>
      {window && <p className="hint">Replaces {(window.from / 24).toFixed(2)}–{(window.to / 24).toFixed(2)} s (whole groups of H3 frames). H3 generates {seconds(window.length)}, of which {seconds(window.from - window.start)} before and {seconds(window.start + window.length - window.to)} after are kept.</p>}
      {problem && <p className="error" role="alert">{problem}</p>}
      <div className="row">
        <button className="primary" disabled={!window || busy} onClick={() => onRedo({ from, to, total, text, seed })}>{busy ? "Starting…" : "Redo this part"}</button>
        <button className="secondary" onClick={onBack}>Back to the result</button>
      </div>
    </section>
  );
}
