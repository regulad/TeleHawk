import type { Rect, Video } from './protocol';

// A timestamp WebCodecs can order chunks by. The server sends them in order, so any step will do.
const MICROSECONDS_PER_FRAME = 16_667;

/**
 * Decodes the server's H.264 with WebCodecs and draws each screen onto its own canvas. Both are
 * drawn from the same decoded frame at the same moment, so they can't drift apart.
 */
export class Picture {
  readonly #top: HTMLCanvasElement;
  readonly #bottom: HTMLCanvasElement;
  readonly #onFailure: (message: string, permanent: boolean) => void;
  #decoder: VideoDecoder | null = null;
  #chunks = 0;

  /** A permanent failure is one that another connection would meet too. */
  constructor(
    top: HTMLCanvasElement,
    bottom: HTMLCanvasElement,
    onFailure: (message: string, permanent: boolean) => void,
  ) {
    this.#top = top;
    this.#bottom = bottom;
    this.#onFailure = onFailure;
  }

  /** Starts over for a stream with this codec and arrangement. Its first frame is a keyframe. */
  configure(video: Video): void {
    this.close();
    this.#top.hidden = !video.top;
    this.#bottom.hidden = !video.bottom;

    // WebCodecs exists only in secure contexts.
    if (!('VideoDecoder' in window)) {
      this.#onFailure("This browser can't decode the picture here. It needs HTTPS and WebCodecs.", true);
      return;
    }

    const decoder = new VideoDecoder({
      output: (frame) => {
        draw(this.#top, frame, video, video.top);
        draw(this.#bottom, frame, video, video.bottom);
        frame.close();
      },
      error: (error) => this.#onFailure(`Can't decode ${video.codec}: ${error.message}`, error.name === 'NotSupportedError'),
    });
    decoder.configure({
      codec: video.codec,
      codedWidth: video.width,
      codedHeight: video.height,
      colorSpace: video.colorSpace,
      optimizeForLatency: true,
    });
    this.#decoder = decoder;
  }

  /** One H.264 access unit, in Annex B form. */
  decode(data: ArrayBuffer, keyFrame: boolean): void {
    if (this.#decoder?.state === 'configured') {
      this.#decoder.decode(
        new EncodedVideoChunk({
          type: keyFrame ? 'key' : 'delta',
          timestamp: this.#chunks++ * MICROSECONDS_PER_FRAME,
          data,
        }),
      );
    }
  }

  close(): void {
    if (this.#decoder && this.#decoder.state !== 'closed') {
      this.#decoder.close();
    }

    this.#decoder = null;
  }
}

/** Makes the canvas the size of one screen and draws that screen of the picture into it. */
function draw(canvas: HTMLCanvasElement, frame: VideoFrame, video: Video, rect: Rect | null): void {
  if (!rect) {
    return;
  }

  const [x, y, width, height] = rect;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }

  // This is a workaround for https://bugs.webkit.org/show_bug.cgi?id=260459: Safari ignores the
  // source rectangle of a VideoFrame. So the whole picture is drawn, shifted so that the screen
  // lands on the canvas, which clips the rest.
  canvas.getContext('2d')?.drawImage(frame, -x, -y, video.width, video.height);
}
