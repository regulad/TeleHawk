import type { Stylus } from './protocol';

// Clockwise from east, one entry per 45 degrees.
const DIRECTIONS = [
  ['Right'],
  ['Right', 'Down'],
  ['Down'],
  ['Down', 'Left'],
  ['Left'],
  ['Left', 'Up'],
  ['Up'],
  ['Up', 'Right'],
];

// The part of the pad's radius around its center that presses nothing.
const DEAD_ZONE = 0.2;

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

function directions(pad: Element, x: number, y: number): string[] {
  const box = pad.getBoundingClientRect();
  const dx = (x - (box.left + box.width / 2)) / (box.width / 2);
  const dy = (y - (box.top + box.height / 2)) / (box.height / 2);
  if (Math.hypot(dx, dy) < DEAD_ZONE) {
    return [];
  }

  const sector = Math.round(Math.atan2(dy, dx) / (Math.PI / 4));
  return DIRECTIONS[(sector + DIRECTIONS.length) % DIRECTIONS.length] ?? [];
}

/** The on-screen buttons and the stylus. */
export class Controls {
  /** Each finger's buttons, and whether it started on the directional pad. */
  readonly #fingers = new Map<number, { pad: Element | null; buttons: string[] }>();
  readonly #screen: HTMLCanvasElement;
  readonly #root: HTMLElement;
  readonly #onChange: () => void;
  #stylus: (Stylus & { pointer: number }) | null = null;
  #touchSize = { width: 0, height: 0 };

  constructor(root: HTMLElement, screen: HTMLCanvasElement, onChange: () => void) {
    this.#root = root;
    this.#screen = screen;
    this.#onChange = onChange;

    for (const pad of root.querySelectorAll('.pad')) {
      pad.addEventListener('pointerdown', (event) => this.#press(event as PointerEvent));
      pad.addEventListener('pointermove', (event) => this.#slide(event as PointerEvent));
      pad.addEventListener('pointerup', (event) => this.#lift(event as PointerEvent));
      pad.addEventListener('pointercancel', (event) => this.#lift(event as PointerEvent));
    }

    screen.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      screen.setPointerCapture(event.pointerId);
      this.#moveStylus(event);
    });
    screen.addEventListener('pointermove', (event) => {
      if (this.#stylus?.pointer === event.pointerId) {
        this.#moveStylus(event);
      }
    });
    for (const type of ['pointerup', 'pointercancel'] as const) {
      screen.addEventListener(type, (event) => {
        if (this.#stylus?.pointer === event.pointerId) {
          this.#stylus = null;
          this.#onChange();
        }
      });
    }

    root.addEventListener('contextmenu', (event) => event.preventDefault());
  }

  /** The stylus's coordinate space, from the server's layout. */
  set touchSize(size: { width: number; height: number }) {
    this.#touchSize = size;
  }

  get stylus(): Stylus | null {
    return this.#stylus;
  }

  /** The buttons held on screen or on a connected gamepad. */
  pressed(): Set<string> {
    const pressed = new Set<string>();
    for (const finger of this.#fingers.values()) {
      for (const name of finger.buttons) {
        pressed.add(name);
      }
    }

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
    this.#stylus = null;
    this.#show();
    this.#onChange();
  }

  #press(event: PointerEvent): void {
    event.preventDefault();
    const pad = (event.target as Element).closest('[data-dpad]');
    this.#fingers.set(event.pointerId, { pad, buttons: [] });
    this.#slide(event);
  }

  #slide(event: PointerEvent): void {
    const finger = this.#fingers.get(event.pointerId);
    if (!finger) {
      return;
    }

    // A thumb that started on the pad keeps steering it, wherever it drifts. Other fingers press
    // whatever is under them, so that sliding from B to A works.
    if (finger.pad) {
      finger.buttons = directions(finger.pad, event.clientX, event.clientY);
    } else {
      const under = document.elementFromPoint(event.clientX, event.clientY)?.closest('button[data-button]');
      const name = under?.getAttribute('data-button');
      finger.buttons = name ? [name] : [];
    }

    this.#show();
    this.#onChange();
  }

  #lift(event: PointerEvent): void {
    if (this.#fingers.delete(event.pointerId)) {
      this.#show();
      this.#onChange();
    }
  }

  #moveStylus(event: PointerEvent): void {
    const { width, height } = this.#touchSize;
    if (!width) {
      return;
    }

    const box = this.#screen.getBoundingClientRect();
    const scale = (value: number, size: number, limit: number) =>
      Math.min(limit - 1, Math.max(0, Math.floor((value / size) * limit)));
    this.#stylus = {
      pointer: event.pointerId,
      x: scale(event.clientX - box.left, box.width, width),
      y: scale(event.clientY - box.top, box.height, height),
    };
    this.#onChange();
  }

  #show(): void {
    const pressed = new Set([...this.#fingers.values()].flatMap((finger) => finger.buttons));
    for (const element of this.#root.querySelectorAll('.pad [data-button]')) {
      element.classList.toggle('down', pressed.has(element.getAttribute('data-button') ?? ''));
    }
  }
}
