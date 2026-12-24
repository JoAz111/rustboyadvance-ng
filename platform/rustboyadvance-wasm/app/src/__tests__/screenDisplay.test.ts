import { describe, expect, it } from 'vitest';
import { RewindVisualEffectController } from '../rewindVisualEffect';
import {
  buildLcdGrid,
  computeScreenLayout,
  effectiveLcdGrid,
  type LcdGridStyle,
  normalizeIntegerScaling,
  normalizeLcdGrid,
  ScreenDisplayController,
  type ScreenLayout,
  type ScreenStageBox,
} from '../screenDisplay';

/** The stage above the touch controls on a 390x844 phone at 3x density. */
const PHONE_PORTRAIT: ScreenStageBox = {
  x: 10,
  y: 96,
  width: 370,
  height: 468,
  maxWidth: 960,
  maxHeight: Number.POSITIVE_INFINITY,
  devicePixelRatio: 3,
};
const FULL_WIDTH = [1110, 740] as const;

function makeView(stage: ScreenStageBox | null = PHONE_PORTRAIT) {
  const layouts: ScreenLayout[] = [];
  const grids: Array<[LcdGridStyle, number, number]> = [];
  const view = {
    stage,
    measureCalls: 0,
    measure() {
      this.measureCalls += 1;
      return this.stage;
    },
    applyLayout: (layout: ScreenLayout) => void layouts.push(layout),
    paintGrid: (...grid: [LcdGridStyle, number, number]) => void grids.push(grid),
  };
  return { view, layouts, grids, display: new ScreenDisplayController(view) };
}

/** Emitted light (0 to 1) per channel over a rectangle of physical pixels. */
function averageLight(
  grid: Uint8ClampedArray,
  gridWidth: number,
  [x0, y0, width, height]: [number, number, number, number],
): number[] {
  return [0, 1, 2].map((channel) => {
    let sum = 0;
    for (let y = y0; y < y0 + height; y++) {
      for (let x = x0; x < x0 + width; x++) {
        sum += (grid[(y * gridWidth + x) * 4 + channel] / 255) ** 2.2;
      }
    }
    return sum / (width * height);
  });
}

describe('screenDisplay settings', () => {
  it('normalizes missing and invalid values to off', () => {
    for (const normalize of [normalizeIntegerScaling, normalizeLcdGrid]) {
      for (const raw of [undefined, null, 1, 'true', 'subpixel']) expect(normalize(raw)).toBe(false);
      expect(normalize(true)).toBe(true);
    }
  });
});

describe('computeScreenLayout', () => {
  it('fills the full width of a phone by default', () => {
    expect(computeScreenLayout(PHONE_PORTRAIT, false)).toMatchObject({
      width: 370,
      height: 247,
      pictureWidth: FULL_WIDTH[0],
      pictureHeight: FULL_WIDTH[1],
    });
  });

  it('snaps 4.6x down to 4x with integer scaling', () => {
    expect(computeScreenLayout(PHONE_PORTRAIT, true)).toMatchObject({
      width: 320,
      height: 214,
      pictureWidth: 960,
      pictureHeight: 640,
    });
  });

  it('starts the picture on whole CSS and physical pixels', () => {
    for (const devicePixelRatio of [1, 1.25, 2, 3]) {
      for (const integerScaling of [false, true]) {
        const stage = { ...PHONE_PORTRAIT, y: 96.4, width: 805, height: 467, devicePixelRatio };
        const layout = computeScreenLayout(stage, integerScaling);
        const left = stage.x + (stage.width - layout.width) / 2 + layout.offsetX;
        const top = stage.y + (stage.height - layout.height) / 2 + layout.offsetY;
        for (const [start, nudge] of [[left, layout.nudgeX], [top, layout.nudgeY]]) {
          expect(start).toBeCloseTo(Math.round(start), 6);
          const physical = (start + nudge) * devicePixelRatio;
          expect(physical).toBeCloseTo(Math.round(physical), 6);
        }
      }
    }
  });

  it('respects the CSS size limits in both modes', () => {
    const desktop = {
      ...PHONE_PORTRAIT,
      width: 1260,
      height: 706,
      maxHeight: 500,
      devicePixelRatio: 2,
    };
    expect(computeScreenLayout(desktop, false)).toMatchObject({ width: 750, height: 500 });
    expect(computeScreenLayout(desktop, true)).toMatchObject({ width: 720, height: 480 });
  });

  it('scales to fit when not even 1x fits', () => {
    const tiny = { ...PHONE_PORTRAIT, width: 180, height: 100, devicePixelRatio: 1 };
    expect(computeScreenLayout(tiny, true)).toMatchObject({ width: 150, height: 100 });
  });
});

describe('LCD grid', () => {
  it('picks the grid by physical scale', () => {
    const styles = [0, 1.9, 2, 3.9, 4, 4.625, 7].map((scale) =>
      effectiveLcdGrid(true, 240 * scale, false),
    );
    expect(styles).toEqual(['off', 'off', 'gaps', 'gaps', 'subpixels', 'subpixels', 'subpixels']);
    expect(effectiveLcdGrid(false, 240 * 7, false)).toBe('off');
  });

  it('is pure grey while rewinding', () => {
    expect(effectiveLcdGrid(true, FULL_WIDTH[0], true)).toBe('gaps');
    const grid = buildLcdGrid('gaps', ...FULL_WIDTH);
    let tinted = 0;
    for (let i = 0; i < grid.length; i += 4) {
      if (grid[i] !== grid[i + 1] || grid[i] !== grid[i + 2]) tinted += 1;
    }
    expect(tinted).toBe(0);
  });

  it('repeats one exact tile at integer scales: red, green, blue, then a dark gap', () => {
    const width = 240 * 4;
    const grid = buildLcdGrid('subpixels', width, 160 * 4);
    const tint = Math.round(255 * 0.85);
    const gap = grid[3 * 4];
    expect(gap).toBeLessThan(tint);
    expect([...grid.slice(0, 16)]).toEqual([
      ...[255, tint, tint, 255],
      ...[tint, 255, tint, 255],
      ...[tint, tint, 255, 255],
      ...[gap, gap, gap, 255],
    ]);

    let different = 0;
    for (let y = 0; y < 160 * 4; y++) {
      for (let x = 0; x < width; x++) {
        const offset = (y * width + x) * 4;
        const tileOffset = ((y % 4) * width + (x % 4)) * 4;
        if (grid[offset] !== grid[tileOffset] || grid[offset + 2] !== grid[tileOffset + 2]) {
          different += 1;
        }
      }
    }
    expect(different).toBe(0);
  });

  it('draws vertical and horizontal gaps equally dark', () => {
    const width = 240 * 4;
    for (const style of ['gaps', 'subpixels'] as const) {
      const grid = buildLcdGrid(style, width, 160 * 4);
      const vertical = averageLight(grid, width, [3, 0, 1, 3]);
      const horizontal = averageLight(grid, width, [0, 3, 3, 1]);
      vertical.forEach((light, channel) => expect(light).toBeCloseTo(horizontal[channel], 2));
    }
  });

  it('keeps full-width brightness even across the screen', () => {
    for (const style of ['gaps', 'subpixels'] as const) {
      const grid = buildLcdGrid(style, ...FULL_WIDTH);
      // The pattern repeats every 8 GBA pixels (37 physical pixels) at 4.625x.
      const first = averageLight(grid, FULL_WIDTH[0], [0, 0, 37, 37]);
      for (const [x, y] of [[37, 0], [0, 37], [370, 333], [1073, 703]]) {
        averageLight(grid, FULL_WIDTH[0], [x, y, 37, 37]).forEach((light, channel) => {
          expect(light).toBeCloseTo(first[channel], 4);
        });
      }
    }
  });

  it('keeps greys neutral and the picture bright at every scale', () => {
    for (const scale of [2, 2.5, 3, 4, 4.225, 4.625, 5, 5.45, 5.85, 7, 10]) {
      const width = Math.floor(240 * scale);
      const height = Math.floor(160 * scale);
      for (const [style, minimum] of [['gaps', 0.75], ['subpixels', 0.5]] as const) {
        const light = averageLight(buildLcdGrid(style, width, height), width, [0, 0, width, height]);
        expect(Math.max(...light) - Math.min(...light)).toBeLessThan(0.005);
        expect(Math.min(...light)).toBeGreaterThan(minimum);
      }
    }
  });
});

describe('ScreenDisplayController', () => {
  it('keeps the grid and integer scaling independent', () => {
    const { display, layouts, grids } = makeView();
    display.sync({ lcdGrid: true });
    expect(layouts.at(-1)?.pictureWidth).toBe(1110);
    expect(grids.at(-1)).toEqual(['subpixels', 1110, 740]);

    display.sync({ integerScaling: true });
    expect(layouts.at(-1)?.pictureWidth).toBe(960);
    expect(grids.at(-1)).toEqual(['subpixels', 960, 640]);

    display.sync({ lcdGrid: false });
    expect(layouts).toHaveLength(2);
    expect(grids.at(-1)?.[0]).toBe('off');
  });

  it('uses integer scaling in fullscreen without the setting', () => {
    const { display, layouts } = makeView();
    display.sync({ fullscreen: true });
    expect(layouts.at(-1)?.pictureWidth).toBe(960);
    display.sync({ fullscreen: false });
    expect(layouts.at(-1)?.pictureWidth).toBe(1110);
  });

  it('skips DOM writes when nothing changed', () => {
    const { display, layouts, grids } = makeView();
    display.sync({ lcdGrid: true });
    for (let i = 0; i < 60; i++) {
      display.refreshLayout();
      display.sync({ lcdGrid: true });
      display.setRewinding(false);
    }
    expect(layouts).toHaveLength(1);
    expect(grids).toHaveLength(1);
  });

  it('waits until the player is visible and follows size and density changes', () => {
    const { view, display, layouts, grids } = makeView(null);
    display.sync({ lcdGrid: true });
    expect(layouts).toHaveLength(0);

    view.stage = PHONE_PORTRAIT;
    display.refreshLayout();
    view.stage = { ...PHONE_PORTRAIT, width: 828, height: 312 };
    display.refreshLayout();
    view.stage = { ...PHONE_PORTRAIT, devicePixelRatio: 1 };
    display.refreshLayout();
    expect(layouts.map((layout) => layout.pictureWidth)).toEqual([1110, 1404, 370]);
    expect(grids.map(([style]) => style)).toEqual(['subpixels', 'subpixels', 'off']);
  });

  it('follows the rewind effect through every way it can end, without measuring', () => {
    const { view, display, grids } = makeView();
    const target = { classList: { toggle: () => undefined } };
    const effect = new RewindVisualEffectController(
      { bezel: target },
      { onChange: ({ active }) => display.setRewinding(active) },
    );
    display.sync({ lcdGrid: true });
    const { measureCalls } = view;

    const endings = [
      () => effect.setRewinding(false),
      () => effect.reset('visibility-hidden'),
      () => effect.setEffectEnabled(false),
    ];
    for (const end of endings) {
      effect.setRewinding(true);
      expect(grids.at(-1)?.[0]).toBe('gaps');
      end();
      expect(grids.at(-1)?.[0]).toBe('subpixels');
    }
    expect(view.measureCalls).toBe(measureCalls);
  });
});
