import { PCM_PLAYER } from './shared';

/** Plays the emulator's sound through the audio worklet. */
export class AudioPlayer {
  #context: AudioContext | null = null;
  #node: AudioWorkletNode | null = null;

  /** Must be called from a user's gesture, which is what lets a phone start sound. */
  async start(sampleRate: number): Promise<void> {
    if (this.#context) {
      await this.#context.resume();
      return;
    }

    // Where Safari offers it: play even with the phone's silent switch on, as a game app would.
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (session) {
      session.type = 'playback';
    }

    if (!('AudioContext' in window)) {
      throw new Error('This browser has no Web Audio.');
    }

    const context = new AudioContext({ sampleRate, latencyHint: 'interactive' });
    this.#context = context;
    // Before the first await, while the gesture still counts.
    const resumed = context.resume();
    if (!context.audioWorklet) {
      throw new Error('Sound needs HTTPS.');
    }

    await context.audioWorklet.addModule('audio-worklet.js');
    this.#node = new AudioWorkletNode(context, PCM_PLAYER, { numberOfInputs: 0, outputChannelCount: [2] });
    this.#node.connect(context.destination);
    await resumed;
  }

  /** Interleaved signed 16-bit stereo. */
  push(samples: ArrayBuffer): void {
    this.#node?.port.postMessage(samples, [samples]);
  }
}
