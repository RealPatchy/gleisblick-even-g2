// Tiny voice-activity detector for 16 kHz s16le PCM chunks. Pure + unit-tested.

export function rms(pcm: Uint8Array): number {
  const n = Math.floor(pcm.length / 2);
  if (!n) return 0;
  const v = new DataView(pcm.buffer, pcm.byteOffset, n * 2);
  let sum = 0;
  for (let i = 0; i < n; i++) { const s = v.getInt16(i * 2, true); sum += s * s; }
  return Math.sqrt(sum / n);
}

export interface VadState {
  noiseFloor: number;     // running estimate of background level
  speech: boolean;        // speech has started
  silenceMs: number;      // silence since the last speech chunk
  speechMs: number;       // total speech duration
  elapsedMs: number;
}

export const newVad = (): VadState => ({ noiseFloor: 0, speech: false, silenceMs: 0, speechMs: 0, elapsedMs: 0 });

/** Feed one chunk; returns the chunk's level. Mutates state. */
export function vadStep(st: VadState, pcm: Uint8Array, rate = 16000): number {
  const level = rms(pcm);
  const ms = (pcm.length / 2 / rate) * 1000;
  st.elapsedMs += ms;
  // learn the background level during the first 300 ms, then follow it slowly downwards
  if (st.elapsedMs <= 300) st.noiseFloor = st.noiseFloor ? Math.min(st.noiseFloor, level) || level : level;
  else if (!st.speech && level < st.noiseFloor) st.noiseFloor = level;
  const threshold = Math.max(500, st.noiseFloor * 3);
  if (level > threshold) { st.speech = true; st.silenceMs = 0; st.speechMs += ms; }
  else if (st.speech) st.silenceMs += ms;
  return level;
}

/** Hands-free mode: stop after a pause once at least a short word was heard. */
export const vadDone = (st: VadState, pauseMs = 1200) => st.speech && st.speechMs >= 150 && st.silenceMs >= pauseMs;
