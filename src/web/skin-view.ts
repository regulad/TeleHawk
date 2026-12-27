// Shows a Delta skin over the whole page: the screens where it puts them, its art above them, and its
// buttons where fingers land.
import { drawArt } from './art';
import { chooseRepresentation, contains, inputsAt, layOut, type Box, type Layout, type Skin } from './skin';
import type { Target } from './video';

// The smaller side of a screen, in CSS pixels, from which a device counts as a tablet.
const TABLET_SIDE = 600;
const TRANSLUCENT_OPACITY = '0.7';

function place(element: HTMLElement, { x, y, width, height }: Box): void {
  Object.assign(element.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` });
}

export class SkinView {
  readonly #surface: HTMLElement;
  readonly #menu: HTMLElement;
  readonly #onChange: () => void;
  #skins: Skin[] = [];
  #shown: Skin | null = null;
  #layout: Layout | null = null;
  #targets: Target[] = [];
  #drawing = 0;

  /** The surface covers the page. onChange runs when the screens move to other canvases. */
  constructor(surface: HTMLElement, menu: HTMLElement, onChange: () => void) {
    this.#surface = surface;
    this.#menu = menu;
    this.#onChange = onChange;
    // A turned phone, or entering or leaving full screen.
    new ResizeObserver(() => this.#arrange()).observe(surface);
  }

  /** Shows the first of these that has a layout for the way up the page is. */
  show(skins: Skin[]): void {
    this.#skins = skins;
    this.#arrange();
  }

  /** The skin on screen. */
  get skin(): Skin | null {
    return this.#shown;
  }
  /** The canvases that take the game's picture. */
  get targets(): Target[] {
    return this.#targets;
  }

  /** The skin's inputs under a point of the page. */
  inputsAt(x: number, y: number): string[] {
    return this.#layout ? inputsAt(this.#layout, x, y) : [];
  }

  /** The touch screen's area if it is under this point and no button is. */
  touchAreaAt(x: number, y: number): Box | null {
    if (!this.#layout || this.inputsAt(x, y).length) {
      return null;
    }

    return this.#layout.items.find((item) => item.kind === 'touch' && contains(item.frame, x, y))?.frame ?? null;
  }

  #arrange(): void {
    const area = this.#surface.getBoundingClientRect();
    const device = Math.min(screen.width, screen.height) >= TABLET_SIDE ? 'ipad' : 'iphone';
    let representation = null;
    this.#shown = null;
    for (const skin of this.#skins) {
      representation = chooseRepresentation(skin, area, device);
      if (representation) {
        this.#shown = skin;
        break;
      }
    }

    this.#layout = representation ? layOut(representation, area) : null;
    this.#surface.dataset['skin'] = this.#shown?.name ?? '';
    const drawing = ++this.#drawing;

    for (const child of [...this.#surface.children]) {
      if (child !== this.#menu) {
        child.remove();
      }
    }

    this.#targets = [];
    if (!representation || !this.#layout) {
      this.#onChange();
      return;
    }

    for (const { input, box } of this.#layout.screens) {
      const canvas = document.createElement('canvas');
      canvas.className = 'screen';
      place(canvas, box);
      this.#surface.append(canvas);
      this.#targets.push({ canvas, region: input });
    }

    // A skin without a menu button gets one, or there would be no way back.
    this.#menu.hidden = this.#layout.items.some((item) => item.inputs.includes('menu'));

    const art = [{ name: representation.art, box: this.#layout.art }, ...this.#layout.items.flatMap((i) => i.art ?? [])];
    const opacity = representation.translucent ? TRANSLUCENT_OPACITY : '';
    void this.#draw(drawing, this.#shown!, art, opacity);
    this.#onChange();
  }

  async #draw(drawing: number, skin: Skin, art: { name: string; box: Box }[], opacity: string): Promise<void> {
    for (const { name, box } of art) {
      const bytes = skin.file(name);
      if (!bytes) {
        continue;
      }

      try {
        const canvas = await drawArt(bytes, box.width * devicePixelRatio, box.height * devicePixelRatio);
        if (drawing !== this.#drawing) {
          return;
        }

        canvas.className = 'art';
        canvas.style.opacity = opacity;
        place(canvas, box);
        this.#surface.append(canvas);
      } catch (error) {
        console.error(`Can't draw ${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
}
