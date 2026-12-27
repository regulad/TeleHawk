// Plays the samples the page posts, through a small buffer that absorbs network jitter. The
// emulator's clock and the phone's drift apart, so playback speeds up or slows down very slightly to
// keep the buffer near its target.
import { PCM_PLAYER } from './shared';

const TARGET_SECONDS = 0.08;
const MAX_SECONDS = 0.25;
const MAX_CORRECTION = 0.005;

class PcmPlayer extends AudioWorkletProcessor {
  // A second of stereo, as two rings.
  readonly #left = new Float32Array(sampleRate);
  readonly #right = new Float32Array(sampleRate);
  #written = 0;
  #read = 0;
  #playing = false;

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
      const samples = new Int16Array(event.data);
      for (let i = 0; i + 1 < samples.length; i += 2) {
        const at = this.#written % this.#left.length;
        this.#left[at] = (samples[i] ?? 0) / 32768;
        this.#right[at] = (samples[i + 1] ?? 0) / 32768;
        this.#written++;
      }
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const [left, right] = outputs[0] ?? [];
    if (!left || !right) {
      return true;
    }

    const target = TARGET_SECONDS * sampleRate;
    let buffered = this.#written - this.#read;
    if (!this.#playing) {
      if (buffered < target) {
        return true;
      }

      this.#playing = true;
    }

    // Far behind, as after the page was in the background: jump to the newest sound.
    if (buffered > MAX_SECONDS * sampleRate) {
      this.#read = this.#written - target;
      buffered = target;
    }

    const rate = 1 + Math.max(-1, Math.min(1, (buffered - target) / target)) * MAX_CORRECTION;
    for (let i = 0; i < left.length; i++) {
      if (this.#written - this.#read < 2) {
        this.#playing = false;
        break;
      }

      const index = Math.floor(this.#read);
      const fraction = this.#read - index;
      const here = index % this.#left.length;
      const next = (index + 1) % this.#left.length;
      left[i] = (this.#left[here] ?? 0) * (1 - fraction) + (this.#left[next] ?? 0) * fraction;
      right[i] = (this.#right[here] ?? 0) * (1 - fraction) + (this.#right[next] ?? 0) * fraction;
      this.#read += rate;
    }

    return true;
  }
}

registerProcessor(PCM_PLAYER, PcmPlayer);
