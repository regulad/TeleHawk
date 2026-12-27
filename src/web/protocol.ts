// The shape of the server's messages. Every value comes from the server: see
// src/TeleHawk/Server/Protocol.cs, which documents the wire format.

export interface Hello {
  type: 'hello';
  kinds: { video: number; audio: number };
  headerLength: number;
  keyFrameFlag: number;
  replacedCloseCode: number;
  sampleRate: number;
  buttons: string[];
  touchWidth: number;
  touchHeight: number;
  /** What the server can encode, best first. */
  offer: Offer[];
}

export interface Offer {
  id: string;
  codec: string;
  width: number;
  height: number;
}

export type Rect = [x: number, y: number, width: number, height: number];

/** The video that follows: how to decode it, and where each screen is in the picture. */
export interface Video {
  type: 'video';
  id: string;
  codec: string;
  width: number;
  height: number;
  colorSpace: VideoColorSpaceInit;
  top: Rect | null;
  bottom: Rect | null;
}

export interface Stylus {
  x: number;
  y: number;
}

/** The whole input state, as the five bytes the server reads. */
export function encodeInput(hello: Hello, pressed: ReadonlySet<string>, stylus: Stylus | null): Uint8Array<ArrayBuffer> {
  const mask = hello.buttons.reduce((bits, name, index) => (pressed.has(name) ? bits | (1 << index) : bits), 0);
  return new Uint8Array([mask & 0xff, mask >> 8, stylus ? 1 : 0, stylus?.x ?? 0, stylus?.y ?? 0]);
}
