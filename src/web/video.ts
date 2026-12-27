import type { Box } from './skin';
import type { Rect, Video } from './protocol';

// A timestamp WebCodecs can order chunks by. The server sends them in order, so any step will do.
const MICROSECONDS_PER_FRAME = 16_667;
// The DS's screen size, which skins give their regions in.
const DS_WIDTH = 256;
const DS_SCREEN_HEIGHT = 192;

/** A canvas that shows a region of the DS's two screens stacked, in DS pixels. */
export interface Target {
  canvas: HTMLCanvasElement;
  region: Box;
}

/**
 * Decodes the server's video with WebCodecs and draws the screens onto their canvases. All are drawn
 * from the same decoded frame at the same moment, so they can't drift apart.
 */
export class Picture {
  readonly #onFailure: (codec: Video, error: DOMException) => void;
  /** The whole picture, kept so that the screens can be drawn again when the layout changes. */
  readonly #sheet = document.createElement('canvas');
  #video: Video | null = null;
  #targets: Target[] = [];
  #decoder: VideoDecoder | null = null;
  #chunks = 0;

  constructor(onFailure: (codec: Video, error: DOMException) => void) {
    this.#onFailure = onFailure;
  }

  set targets(targets: Target[]) {
    this.#targets = targets;
    this.#draw();
  }

  /** Starts over for a stream with this codec and arrangement. Its first frame is a keyframe. */
  configure(video: Video): void {
    this.close();
    this.#video = video;
    this.#sheet.width = video.width;
    this.#sheet.height = video.height;

    const decoder = new VideoDecoder({
      output: (frame) => {
        const context = this.#sheet.getContext('2d')!;
        context.imageSmoothingEnabled = false;
        // The whole frame at once. Safari ignores a VideoFrame's source rectangle
        // (https://bugs.webkit.org/show_bug.cgi?id=260459), so the screens are cut from the canvas.
        context.drawImage(frame, 0, 0, video.width, video.height);
        frame.close();
        this.#draw();
      },
      error: (error) => this.#onFailure(video, error),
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

  /** One encoded frame: an H.264 access unit in Annex B form, or an AV1 temporal unit. */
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

  #draw(): void {
    const video = this.#video;
    if (!video) {
      return;
    }

    // Where the tool can't find the screens in BizHawk's frame, as in a rotated layout, it sends the
    // whole frame as the top screen, which then isn't 4:3. The first screen shows all of it.
    const whole = !video.bottom && video.top && video.top[2] * 3 !== video.top[3] * 4 ? video.top : null;
    for (const { canvas, region } of whole ? this.#targets.slice(0, 1) : this.#targets) {
      const [x, y, width, height] = whole ?? inPicture(video, region);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      const context = canvas.getContext('2d')!;
      context.imageSmoothingEnabled = false;
      context.drawImage(this.#sheet, x, y, width, height, 0, 0, width, height);
    }
  }
}

/** Where a region of the DS's two screens is in the picture, which holds the ones that are shown. */
function inPicture(video: Video, region: Box): Rect {
  const scale = video.width / DS_WIDTH;
  const first = video.top ? 0 : DS_SCREEN_HEIGHT;
  return [region.x * scale, (region.y - first) * scale, region.width * scale, region.height * scale].map(Math.round) as Rect;
}
