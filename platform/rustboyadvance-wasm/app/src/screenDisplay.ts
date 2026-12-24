import { computeGbaCanvasRect, GBA_NATIVE_HEIGHT, GBA_NATIVE_WIDTH } from './fullscreenController';

export const DEFAULT_INTEGER_SCALING = false;
export const DEFAULT_LCD_GRID = false;

/** Below this scale the lines would cover most of each GBA pixel. */
export const MIN_LCD_GRID_SCALE = 2;
/** Three color stripes plus the dark gap need at least four physical pixels. */
export const MIN_SUBPIXEL_GRID_SCALE = 4;

/** Average brightness the dark gaps may take away. Thinner relative gaps can be darker. */
const GAP_BRIGHTNESS_LOSS = 0.12;
const MAX_GAP_DARKNESS = 0.35;
/** How much each color stripe dims the other two channels. */
const SUBPIXEL_TINT = 0.15;
const DISPLAY_GAMMA = 2.2;

/** What the LCD grid draws: nothing, dark gaps, or dark gaps with red, green and blue stripes. */
export type LcdGridStyle = 'off' | 'gaps' | 'subpixels';

export function normalizeIntegerScaling(raw: unknown): boolean {
  return typeof raw === 'boolean' ? raw : DEFAULT_INTEGER_SCALING;
}

export function normalizeLcdGrid(raw: unknown): boolean {
  return typeof raw === 'boolean' ? raw : DEFAULT_LCD_GRID;
}

/** Space available to the bezel, in CSS pixels. */
export interface ScreenStageBox {
  x: number;
  y: number;
  width: number;
  height: number;
  maxWidth: number;
  maxHeight: number;
  devicePixelRatio: number;
}

export interface ScreenLayout {
  /** Bezel size in CSS pixels. */
  width: number;
  height: number;
  /** Moves the centered bezel onto whole CSS pixels. */
  offsetX: number;
  offsetY: number;
  /** Moves the picture from there onto whole physical pixels. Only matters at fractional DPRs. */
  nudgeX: number;
  nudgeY: number;
  /** Picture size in physical pixels. */
  pictureWidth: number;
  pictureHeight: number;
}

function computePictureSize(
  width: number,
  height: number,
  dpr: number,
  integerScaling: boolean,
): [number, number] {
  if (integerScaling) {
    const { isIntegerScaled, scaleFactor } = computeGbaCanvasRect(width, height, dpr);
    if (isIntegerScaled) return [GBA_NATIVE_WIDTH * scaleFactor, GBA_NATIVE_HEIGHT * scaleFactor];
  }
  const aspect = GBA_NATIVE_WIDTH / GBA_NATIVE_HEIGHT;
  const pictureWidth = Math.max(1, Math.floor(Math.min(width, height * aspect) * dpr));
  return [pictureWidth, Math.max(1, Math.floor(pictureWidth / aspect))];
}

/** Sizes the screen for every view: portrait, landscape, desktop and fullscreen. */
export function computeScreenLayout(stage: ScreenStageBox, integerScaling: boolean): ScreenLayout {
  const dpr = stage.devicePixelRatio;
  const [pictureWidth, pictureHeight] = computePictureSize(
    Math.min(stage.width, stage.maxWidth),
    Math.min(stage.height, stage.maxHeight),
    dpr,
    integerScaling,
  );
  const width = Math.ceil(pictureWidth / dpr);
  const height = Math.ceil(pictureHeight / dpr);
  const centeredX = stage.x + (stage.width - width) / 2;
  const centeredY = stage.y + (stage.height - height) / 2;
  const x = Math.round(centeredX);
  const y = Math.round(centeredY);
  return {
    width,
    height,
    offsetX: x - centeredX,
    offsetY: y - centeredY,
    nudgeX: Math.round(x * dpr) / dpr - x,
    nudgeY: Math.round(y * dpr) / dpr - y,
    pictureWidth,
    pictureHeight,
  };
}

/** Picks the grid that can be drawn cleanly. Rewind drops the color stripes to stay monochrome. */
export function effectiveLcdGrid(
  enabled: boolean,
  pictureWidth: number,
  rewinding: boolean,
): LcdGridStyle {
  const scale = pictureWidth / GBA_NATIVE_WIDTH;
  if (!enabled || scale < MIN_LCD_GRID_SCALE) return 'off';
  return scale >= MIN_SUBPIXEL_GRID_SCALE && !rewinding ? 'subpixels' : 'gaps';
}

function overlap(startA: number, endA: number, startB: number, endB: number): number {
  return Math.max(0, Math.min(endA, endB) - Math.max(startA, startB));
}

/** How much of physical pixel `position` falls between `from` and `to` of any GBA pixel. */
function coverage(position: number, scale: number, from: number, to: number): number {
  let covered = 0;
  for (let start = Math.floor(position / scale) * scale; start < position + 1; start += scale) {
    covered += overlap(position, position + 1, start + from, start + to);
  }
  return covered;
}

/**
 * Builds the grid as RGBA, one value per physical pixel. Each GBA pixel gets a dark gap, one
 * physical pixel wide, along its right and bottom edges, and optional color stripes.
 *
 * The grid is multiplied with the picture, so black stays black. At fractional scales a gap or
 * stripe can end partway through a physical pixel. That pixel gets the average light of the areas
 * it covers, which keeps brightness even across the screen and greys neutral.
 */
export function buildLcdGrid(
  style: Exclude<LcdGridStyle, 'off'>,
  width: number,
  height: number,
): Uint8ClampedArray<ArrayBuffer> {
  const scaleX = width / GBA_NATIVE_WIDTH;
  const scaleY = height / GBA_NATIVE_HEIGHT;
  const litWidth = scaleX - 1;
  const litHeight = scaleY - 1;
  const gapCoverage = 1 - (litWidth * litHeight) / (scaleX * scaleY);
  const gapDarkness = Math.min(MAX_GAP_DARKNESS, GAP_BRIGHTNESS_LOSS / gapCoverage);
  const gapLight = (1 - gapDarkness) ** DISPLAY_GAMMA;
  const tintLight = style === 'subpixels' ? (1 - SUBPIXEL_TINT) ** DISPLAY_GAMMA : 1;
  const stripeWidth = litWidth / 3;
  const averageStripeLight = (1 + 2 * tintLight) / 3;

  // How much light each column lets through, split into its lit part and its gap part.
  const litLight = new Float64Array(width * 3);
  const gapColumnLight = new Float64Array(width);
  for (let x = 0; x < width; x++) {
    const lit = coverage(x, scaleX, 0, litWidth);
    // Darkens the average stripe, so vertical gaps stand out from the stripes beside them.
    gapColumnLight[x] = (1 - lit) * averageStripeLight * gapLight;
    for (let channel = 0; channel < 3; channel++) {
      const stripeStart = channel * stripeWidth;
      const stripe = coverage(x, scaleX, stripeStart, stripeStart + stripeWidth);
      litLight[x * 3 + channel] = stripe + (lit - stripe) * tintLight;
    }
  }

  const grid = new Uint8ClampedArray(width * height * 4);
  const rowsByCoverage = new Map<string, number>();
  for (let y = 0; y < height; y++) {
    const rowLit = coverage(y, scaleY, 0, litHeight);
    const rowStart = y * width * 4;
    const key = rowLit.toFixed(6);
    const sameRow = rowsByCoverage.get(key);
    if (sameRow !== undefined) {
      grid.copyWithin(rowStart, sameRow, sameRow + width * 4);
      continue;
    }
    rowsByCoverage.set(key, rowStart);

    const rowLight = rowLit + (1 - rowLit) * gapLight;
    // With stripes, horizontal gaps also darken the vertical ones where they cross. Plain gaps
    // stand out without that, and stay brighter.
    const crossingLight = style === 'subpixels' ? rowLight : 1;
    for (let x = 0; x < width; x++) {
      const offset = rowStart + x * 4;
      for (let channel = 0; channel < 3; channel++) {
        const light = litLight[x * 3 + channel] * rowLight + gapColumnLight[x] * crossingLight;
        grid[offset + channel] = Math.round(light ** (1 / DISPLAY_GAMMA) * 255);
      }
      grid[offset + 3] = 255;
    }
  }
  return grid;
}

export interface ScreenDisplayView {
  /** Returns null while the player is hidden. */
  measure(): ScreenStageBox | null;
  applyLayout(layout: ScreenLayout, devicePixelRatio: number): void;
  paintGrid(style: LcdGridStyle, width: number, height: number): void;
}

export interface ScreenDisplayState {
  integerScaling: boolean;
  lcdGrid: boolean;
  fullscreen: boolean;
  rewinding: boolean;
}

/**
 * Owns the size of the game screen and the LCD grid on top of it.
 *
 * - Fullscreen always uses integer scaling. The grid works at any scale.
 * - The DOM is only written when the layout or the visible grid changes.
 * - Never touches the emulator, its framebuffer or the replay buffer.
 */
export class ScreenDisplayController {
  private readonly view: ScreenDisplayView;
  private state: ScreenDisplayState = {
    integerScaling: DEFAULT_INTEGER_SCALING,
    lcdGrid: DEFAULT_LCD_GRID,
    fullscreen: false,
    rewinding: false,
  };
  private pictureWidth = 0;
  private pictureHeight = 0;
  private appliedLayout = '';
  private appliedGrid = '';

  constructor(view: ScreenDisplayView) {
    this.view = view;
  }

  sync(patch: Partial<ScreenDisplayState>): void {
    this.state = { ...this.state, ...patch };
    this.refreshLayout();
  }

  /** Swaps the grid without measuring the page, so starting a rewind stays cheap. */
  setRewinding(rewinding: boolean): void {
    this.state.rewinding = rewinding;
    this.refreshGrid();
  }

  refreshLayout(): void {
    const stage = this.view.measure();
    if (!stage) return;

    const layout = computeScreenLayout(stage, this.state.fullscreen || this.state.integerScaling);
    const key = JSON.stringify([layout, stage.devicePixelRatio]);
    if (key !== this.appliedLayout) {
      this.appliedLayout = key;
      this.pictureWidth = layout.pictureWidth;
      this.pictureHeight = layout.pictureHeight;
      this.view.applyLayout(layout, stage.devicePixelRatio);
    }
    this.refreshGrid();
  }

  private refreshGrid(): void {
    const { pictureWidth, pictureHeight } = this;
    const style = effectiveLcdGrid(this.state.lcdGrid, pictureWidth, this.state.rewinding);
    const key = style === 'off' ? style : `${style}:${pictureWidth}x${pictureHeight}`;
    if (key !== this.appliedGrid) {
      this.appliedGrid = key;
      this.view.paintGrid(style, pictureWidth, pictureHeight);
    }
  }
}

export interface ScreenDisplayElements {
  stage: HTMLElement;
  bezel: HTMLElement;
  canvas: HTMLCanvasElement;
  overlay: HTMLCanvasElement;
}

/** Reads a CSS size limit. Percentages and `none` add nothing beyond the stage size. */
function parseSizeLimit(value: string): number {
  return value.endsWith('px') ? Number.parseFloat(value) : Number.POSITIVE_INFINITY;
}

/**
 * Browsers snap canvas boxes and CSS background tiles to units that do not divide evenly at 3x
 * density, which drops rows and makes the grid drift. Both canvases therefore keep whole-pixel
 * boxes and are scaled with a transform, which is exact.
 */
export function createDomScreenDisplayView(elements: ScreenDisplayElements): ScreenDisplayView {
  const { stage, bezel, canvas, overlay } = elements;
  return {
    measure() {
      const { x, y, width, height } = stage.getBoundingClientRect();
      if (width === 0 || height === 0) return null;
      const limits = getComputedStyle(bezel);
      return {
        x,
        y,
        width,
        height,
        maxWidth: parseSizeLimit(limits.maxWidth),
        maxHeight: parseSizeLimit(limits.maxHeight),
        devicePixelRatio: window.devicePixelRatio || 1,
      };
    },

    applyLayout(layout, devicePixelRatio) {
      const nudge = `translate(${layout.nudgeX}px, ${layout.nudgeY}px)`;
      const scaleX = layout.pictureWidth / GBA_NATIVE_WIDTH / devicePixelRatio;
      const scaleY = layout.pictureHeight / GBA_NATIVE_HEIGHT / devicePixelRatio;
      bezel.style.width = `${layout.width}px`;
      bezel.style.height = `${layout.height}px`;
      bezel.style.left = `${layout.offsetX}px`;
      bezel.style.top = `${layout.offsetY}px`;
      canvas.style.transform = `${nudge} scale(${scaleX}, ${scaleY})`;
      overlay.style.transform = `${nudge} scale(${1 / devicePixelRatio})`;
    },

    paintGrid(style, width, height) {
      overlay.hidden = style === 'off';
      // Resizing also clears the canvas, and a zero size frees its memory.
      overlay.width = style === 'off' ? 0 : width;
      overlay.height = style === 'off' ? 0 : height;
      if (style === 'off') return;
      const grid = new ImageData(buildLcdGrid(style, width, height), width);
      overlay.getContext('2d')?.putImageData(grid, 0, 0);
    },
  };
}
