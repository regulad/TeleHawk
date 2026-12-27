import type { Stylus } from './protocol';
import type { Box } from './skin';
import type { SkinView } from './skin-view';

// A skin's menu button, which is held like any other and opens the menu when it is let go.
const MENU = 'Menu';

// The vibration a button press asks for, in milliseconds: long enough for the haptics polyfill to see
// it while the same event is being handled, and short enough that the next movement doesn't tick too.
const TICK_MILLISECONDS = 5;

// The W3C standard gamepad's button indices, by the DS button in the same position.
// https://w3c.github.io/gamepad/#remapping
const GAMEPAD_BUTTONS: ReadonlyArray<readonly [number, string]> = [
  [0, 'B'],
  [1, 'A'],
  [2, 'Y'],
  [3, 'X'],
  [4, 'L'],
  [5, 'R'],
  [8, 'Select'],
  [9, 'Start'],
  [12, 'Up'],
  [13, 'Down'],
  [14, 'Left'],
  [15, 'Right'],
];

/** A skin's input names are in lower case; the server's buttons start with a capital. */
function capitalized(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1).toLowerCase();
}

/** The skin's buttons and touch screen, and gamepads. */
export class Controls {
  /** The buttons under each finger. */
  readonly #fingers = new Map<number, string[]>();
  /** The fingers that pressed a button and haven't ticked for it yet. */
  readonly #owed = new Set<number>();
  readonly #skin: SkinView;
  readonly #onChange: () => void;
  #stylus: (Stylus & { pointer: number; area: Box }) | null = null;
  #touchSize = { width: 0, height: 0 };

  constructor(surface: HTMLElement, skin: SkinView, onChange: () => void, onMenu: () => void) {
    this.#skin = skin;
    this.#onChange = onChange;

    surface.addEventListener('pointerdown', (event) => {
      // The skin view's own menu button takes its clicks itself.
      if ((event.target as Element).closest('button')) {
        return;
      }

      event.preventDefault();
      surface.setPointerCapture(event.pointerId);
      const area = skin.touchAreaAt(event.clientX, event.clientY);
      if (area) {
        this.#moveStylus(event, area);
      } else {
        this.#fingers.set(event.pointerId, []);
        this.#slide(event);
      }
    });
    surface.addEventListener('pointermove', (event) => {
      if (this.#stylus?.pointer === event.pointerId) {
        this.#moveStylus(event, this.#stylus.area);
      } else {
        this.#slide(event);
      }
    });
    for (const type of ['pointerup', 'pointercancel'] as const) {
      surface.addEventListener(type, (event) => {
        if (this.#stylus?.pointer === event.pointerId) {
          this.#stylus = null;
          this.#onChange();
          return;
        }

        const buttons = this.#fingers.get(event.pointerId);
        if (buttons) {
          this.#tick(event.pointerId);
          this.#fingers.delete(event.pointerId);
          this.#onChange();
          if (type === 'pointerup' && buttons.includes(MENU)) {
            onMenu();
          }
        }
      });
    }

    surface.addEventListener('contextmenu', (event) => event.preventDefault());
  }

  /** The stylus's coordinate space, from the server's layout. */
  set touchSize(size: { width: number; height: number }) {
    this.#touchSize = size;
  }

  get stylus(): Stylus | null {
    return this.#stylus;
  }

  /** The buttons held on the skin or on a connected gamepad. */
  pressed(): Set<string> {
    const pressed = new Set([...this.#fingers.values()].flat());

    // Gamepads exist only in secure contexts.
    for (const gamepad of navigator.getGamepads?.() ?? []) {
      if (!gamepad) {
        continue;
      }

      for (const [index, name] of GAMEPAD_BUTTONS) {
        if (gamepad.buttons[index]?.pressed) {
          pressed.add(name);
        }
      }

      const [x = 0, y = 0] = gamepad.axes;
      if (Math.abs(x) > 0.5) {
        pressed.add(x < 0 ? 'Left' : 'Right');
      }

      if (Math.abs(y) > 0.5) {
        pressed.add(y < 0 ? 'Up' : 'Down');
      }
    }

    return pressed;
  }

  releaseAll(): void {
    this.#fingers.clear();
    this.#owed.clear();
    this.#stylus = null;
    this.#onChange();
  }

  /** A finger presses whatever is under it, so that sliding from B to A works. */
  #slide(event: PointerEvent): void {
    const held = this.#fingers.get(event.pointerId);
    if (!held) {
      return;
    }

    const buttons = this.#skin.inputsAt(event.clientX, event.clientY).map(capitalized);
    if (buttons.some((button) => !held.includes(button))) {
      this.#owed.add(event.pointerId);
    }

    // Not as the finger comes down: on an iPhone, only its movement and its release can tick.
    if (event.type === 'pointermove') {
      this.#tick(event.pointerId);
    }

    this.#fingers.set(event.pointerId, buttons);
    this.#onChange();
  }

  /** The tap a phone gives for a button, as Delta gives one for each it newly presses. */
  #tick(pointer: number): void {
    if (this.#owed.delete(pointer)) {
      navigator.vibrate?.(TICK_MILLISECONDS);
    }
  }

  #moveStylus(event: PointerEvent, area: Box): void {
    const { width, height } = this.#touchSize;
    if (!width) {
      return;
    }

    const scale = (value: number, size: number, limit: number) =>
      Math.min(limit - 1, Math.max(0, Math.floor((value / size) * limit)));
    this.#stylus = {
      pointer: event.pointerId,
      area,
      x: scale(event.clientX - area.x, area.width, width),
      y: scale(event.clientY - area.y, area.height, height),
    };
    this.#onChange();
  }
}
