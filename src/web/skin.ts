// Delta's controller skins (.deltaskin): a zip holding info.json and the art. Nothing that runs on the
// web reads them, so the rules here follow DeltaCore, which Delta itself uses:
// https://github.com/rileytestut/DeltaCore/blob/2b87c070e1feff5905d1f8f32cf539671b1e2436/DeltaCore/Model/ControllerSkin.swift
// and, for layout and hit testing, its GameViewController.swift and ButtonsInputView.swift.
import { unzipSync } from 'fflate';

const DS = 'com.rileytestut.delta.game.ds';

/** The DS's two screens stacked, which is the space a skin's inputFrame is in. */
export const DS_SCREENS: Box = { x: 0, y: 0, width: 256, height: 384 };

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

/** What a skin's frame is relative to: the skin's art, or the area left for the game. */
type Placement = 'controller' | 'app';

export interface Screen {
  /** The part of the DS's screens to show, in DS pixels. */
  input: Box;
  /** Where to show it, as fractions of what it is placed in. Null fits it into the free space. */
  output: Box | null;
  placement: Placement;
}

interface Art {
  name: string;
  /** As fractions of the skin's mapping size. */
  width: number;
  height: number;
}

export interface Item {
  kind: 'buttons' | 'directions' | 'touch';
  /** For directions: up, down, left and right, in that order. */
  inputs: string[];
  /** As fractions of what it is placed in, like a screen's output. */
  frame: Box;
  /** The frame with its extended edges, which is what a finger has to hit. */
  extended: Box;
  placement: Placement;
  /** An image of its own, such as a thumbstick's. */
  art: Art | null;
}

export interface Representation {
  /** The file in the skin that shows the whole controller. */
  art: string;
  mapping: Size;
  translucent: boolean;
  screens: Screen[];
  items: Item[];
}

export interface Skin {
  name: string;
  /** A file of the skin's, extracted when first asked for: a skin can be tens of megabytes. */
  file: (name: string) => Uint8Array | undefined;
  representations: { device: string; display: string; orientation: string; representation: Representation }[];
}

// Buttons stay this far above the bottom of the page, where an iPhone has its home indicator.
const BOTTOM_CLEARANCE = 14;

/** A representation placed in an area, everything in the area's pixels. */
export interface Layout {
  art: Box;
  screens: { input: Box; box: Box }[];
  items: (Omit<Item, 'placement' | 'art'> & { art: { name: string; box: Box } | null })[];
}

type Json = Record<string, unknown>;

function object(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : null;
}

function number(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function box(value: unknown): Box | null {
  const found = object(value);
  if (!found || !(number(found['width']) > 0) || !(number(found['height']) > 0)) {
    return null;
  }

  return { x: number(found['x']), y: number(found['y']), width: number(found['width']), height: number(found['height']) };
}

function scaled(frame: Box, by: Size): Box {
  return { x: frame.x / by.width, y: frame.y / by.height, width: frame.width / by.width, height: frame.height / by.height };
}

function placement(value: unknown, fallback: Placement): Placement {
  return value === 'app' || value === 'controller' ? value : fallback;
}

function parseScreens(data: Json, mapping: Size): Screen[] {
  const screens = (Array.isArray(data['screens']) ? data['screens'] : []).flatMap((value): Screen[] => {
    const screen = object(value);
    if (!screen) {
      return [];
    }

    const output = box(screen['outputFrame']);
    const placed = placement(screen['placement'], output ? 'controller' : 'app');
    return [
      {
        input: box(screen['inputFrame']) ?? DS_SCREENS,
        // An app placement's frame is already relative.
        output: output && placed === 'controller' ? scaled(output, mapping) : output,
        placement: placed,
      },
    ];
  });
  if (screens.length) {
    return screens;
  }

  const single = box(data['gameScreenFrame']);
  return [
    single
      ? { input: DS_SCREENS, output: scaled(single, mapping), placement: 'controller' }
      : { input: DS_SCREENS, output: null, placement: 'app' },
  ];
}

function parseItem(value: unknown, edges: Json, mapping: Size): Item | null {
  const item = object(value);
  const frame = box(item?.['frame']);
  if (!item || !frame) {
    return null;
  }

  let kind: Item['kind'];
  let inputs: string[];
  const named = object(item['inputs']);
  if (Array.isArray(item['inputs'])) {
    kind = 'buttons';
    inputs = item['inputs'].filter((input) => typeof input === 'string');
  } else if (named && ['up', 'down', 'left', 'right'].every((way) => typeof named[way] === 'string')) {
    kind = 'directions';
    inputs = [named['up'], named['down'], named['left'], named['right']] as string[];
  } else if (named && 'x' in named && 'y' in named) {
    kind = 'touch';
    inputs = [];
  } else {
    return null;
  }

  const own = object(item['extendedEdges']) ?? {};
  const edge = (side: string) => number(own[side], number(edges[side]));
  const extended = {
    x: frame.x - edge('left'),
    y: frame.y - edge('top'),
    width: frame.width + edge('left') + edge('right'),
    height: frame.height + edge('top') + edge('bottom'),
  };

  const image = object(item['asset']) ?? object(item['thumbstick']);
  const name = image?.['name'] ?? image?.['normal'];
  const placed = placement(item['placement'], 'controller');
  const relative = (rect: Box) => (placed === 'controller' ? scaled(rect, mapping) : rect);
  return {
    kind,
    inputs,
    frame: relative(frame),
    extended: relative(extended),
    placement: placed,
    art:
      typeof name === 'string'
        ? { name, width: number(image?.['width']) / mapping.width, height: number(image?.['height']) / mapping.height }
        : null,
  };
}

function parseRepresentation(value: unknown, files: ReadonlySet<string>): Representation | null {
  const data = object(value);
  const size = object(data?.['mappingSize']);
  const mapping = { width: number(size?.['width']), height: number(size?.['height']) };
  const assets = object(data?.['assets']);
  // A vector image if there is one, or else the largest bitmap.
  const art = assets?.['resizable'] ?? assets?.['large'] ?? assets?.['medium'] ?? assets?.['small'];
  if (!data || !(mapping.width > 0 && mapping.height > 0) || typeof art !== 'string' || !files.has(art)) {
    return null;
  }

  const edges = object(data['extendedEdges']) ?? {};
  return {
    art,
    mapping,
    translucent: data['translucent'] === true,
    screens: parseScreens(data, mapping),
    items: (Array.isArray(data['items']) ? data['items'] : []).flatMap((item) => parseItem(item, edges, mapping) ?? []),
  };
}

/** Reads a .deltaskin file, or throws what is wrong with it. */
export function parseSkin(bytes: Uint8Array): Skin {
  const names = new Set<string>();
  const extracted = new Map<string, Uint8Array>();
  const file = (wanted: string) => {
    let found = extracted.get(wanted);
    if (!found) {
      found = unzipSync(bytes, { filter: ({ name }) => (names.add(name), name === wanted) })[wanted];
      if (found) {
        extracted.set(wanted, found);
      }
    }

    return found;
  };

  let text: Uint8Array | undefined;
  try {
    // This also lists every file.
    text = file('info.json');
  } catch {
    throw new Error("This isn't a Delta skin: it isn't a zip file.");
  }

  if (!text) {
    throw new Error("This isn't a Delta skin: it has no info.json.");
  }

  const info = object(JSON.parse(new TextDecoder().decode(text)));
  const type = info?.['gameTypeIdentifier'];
  if (typeof type !== 'string' || type.toLowerCase() !== DS) {
    throw new Error("This skin isn't for the Nintendo DS.");
  }

  const representations: Skin['representations'] = [];
  for (const [device, displays] of Object.entries(object(info?.['representations']) ?? {})) {
    for (const [display, orientations] of Object.entries(object(displays) ?? {})) {
      for (const [orientation, value] of Object.entries(object(orientations) ?? {})) {
        const representation = parseRepresentation(value, names);
        if (representation) {
          representations.push({ device, display, orientation, representation });
        }
      }
    }
  }

  if (!representations.length) {
    throw new Error('This skin has no layout that can be shown.');
  }

  return { name: typeof info?.['name'] === 'string' ? info['name'] : 'Unnamed skin', file, representations };
}

/**
 * The layout for an area of this size, or null if the skin has none for its orientation. Delta picks
 * by the device's model. A page only gets part of a screen, in a browser's tab, so this picks the one
 * whose shape is closest to the area's.
 */
export function chooseRepresentation(skin: Skin, area: Size, device: 'iphone' | 'ipad'): Representation | null {
  const orientation = area.width > area.height ? 'landscape' : 'portrait';
  // A split view skin is a strip along the bottom of an iPad that another app shares, and one without
  // buttons or a touch screen can't be played.
  const candidates = skin.representations.filter(
    (r) => r.orientation === orientation && r.display !== 'splitView' && r.representation.items.length,
  );
  // The folding iPhone's displays have layouts of their own, which are a last resort elsewhere.
  const regular = candidates.filter((r) => r.display === 'standard' || r.display === 'edgeToEdge');
  const own = regular.filter((r) => r.device === device);
  const distance = ({ mapping }: Representation) => Math.abs(Math.log(mapping.width / mapping.height / (area.width / area.height)));
  return (
    (own.length ? own : regular.length ? regular : candidates)
      .map((r) => r.representation)
      .sort((a, b) => distance(a) - distance(b))[0] ?? null
  );
}

/** The largest box of this shape that fits into the area, centered. */
function fit(shape: Size, area: Box): Box {
  const scale = Math.min(area.width / shape.width, area.height / shape.height);
  const width = shape.width * scale;
  const height = shape.height * scale;
  return { x: area.x + (area.width - width) / 2, y: area.y + (area.height - height) / 2, width, height };
}

function within(relative: Box, of: Box): Box {
  return {
    x: of.x + relative.x * of.width,
    y: of.y + relative.y * of.height,
    width: relative.width * of.width,
    height: relative.height * of.height,
  };
}

/**
 * Where the art goes in a portrait page. Only the screens and the buttons have to be on it, so the art
 * around them may run past the top, under the status bar, and past the bottom. Delta's skin has nothing
 * but decoration above its top screen, and gets larger for it.
 */
function aroundControls({ mapping, screens, items }: Representation, area: Size): Box {
  const parts = [
    ...screens.flatMap((screen) => (screen.placement === 'controller' && screen.output ? [screen.output] : [])),
    ...items.flatMap((item) => (item.placement === 'controller' ? [item.frame] : [])),
  ];
  const top = Math.min(...parts.map((part) => part.y)) * mapping.height;
  const bottom = Math.max(...parts.map((part) => part.y + part.height)) * mapping.height;
  const scale = Math.min(area.width / mapping.width, (area.height - BOTTOM_CLEARANCE) / (bottom - top));
  const width = mapping.width * scale;
  const height = mapping.height * scale;
  // At the bottom, under the thumbs, or as far past it as keeps the highest of them on the page.
  return { x: (area.width - width) / 2, y: Math.max(area.height - height, -top * scale), width, height };
}

export function layOut(representation: Representation, area: Size): Layout {
  // Not spread: a DOMRect's width and height are on its prototype, so spreading one copies neither.
  const whole = { x: 0, y: 0, width: area.width, height: area.height };
  const { mapping, screens, items } = representation;
  let art = fit(mapping, whole);
  let free: Box = whole;
  if (area.height >= area.width) {
    if (screens.some((screen) => screen.placement === 'controller')) {
      art = aroundControls(representation, area);
    } else {
      // A skin that places no screens on its art sits at the bottom, below the game.
      art = { ...art, y: area.height - art.height };
      free = { ...whole, height: art.y };
    }
  }

  const app = fit(DS_SCREENS, free);
  const placedIn = (placement: Placement) => (placement === 'controller' ? art : app);
  const placed = screens.flatMap((screen) =>
    screen.output ? [{ input: screen.input, box: within(screen.output, placedIn(screen.placement)) }] : [],
  );

  // Screens without a frame of their own share the free space, one above the other.
  const loose = screens.filter((screen) => !screen.output);
  if (loose.length) {
    const size = {
      width: Math.max(...loose.map((screen) => screen.input.width)),
      height: loose.reduce((sum, screen) => sum + screen.input.height, 0),
    };
    const stack = fit(size, loose.every((screen) => screen.placement === 'controller') ? art : free);
    const scale = stack.width / size.width;
    let y = stack.y;
    for (const { input } of loose) {
      const width = input.width * scale;
      placed.push({ input, box: { x: stack.x + (stack.width - width) / 2, y, width, height: input.height * scale } });
      y += input.height * scale;
    }
  }

  return {
    art,
    screens: placed,
    items: items.map((item) => {
      const frame = within(item.frame, placedIn(item.placement));
      let image = null;
      if (item.art) {
        const width = item.art.width * art.width;
        const height = item.art.height * art.height;
        const x = frame.x + (frame.width - width) / 2;
        image = { name: item.art.name, box: { x, y: frame.y + (frame.height - height) / 2, width, height } };
      }

      return {
        kind: item.kind,
        inputs: item.inputs,
        frame,
        extended: within(item.extended, placedIn(item.placement)),
        art: image,
      };
    }),
  };
}

export function contains({ x, y, width, height }: Box, px: number, py: number): boolean {
  return px >= x && px < x + width && py >= y && py < y + height;
}

/** The inputs under a point, by the skin's names for them. */
export function inputsAt(layout: Layout, x: number, y: number): string[] {
  return layout.items.flatMap((item) => {
    if (item.kind === 'touch' || !contains(item.extended, x, y)) {
      return [];
    }

    if (item.kind === 'buttons') {
      return item.inputs;
    }

    // The pad is divided in thirds each way: the outer thirds press, and the corners press two.
    const { frame } = item;
    const [up, down, left, right] = item.inputs as [string, string, string, string];
    const pressed = [];
    if (y < frame.y + frame.height / 3) {
      pressed.push(up);
    }

    if (y >= frame.y + (frame.height * 2) / 3) {
      pressed.push(down);
    }

    if (x < frame.x + frame.width / 3) {
      pressed.push(left);
    }

    if (x >= frame.x + (frame.width * 2) / 3) {
      pressed.push(right);
    }

    return pressed;
  });
}
