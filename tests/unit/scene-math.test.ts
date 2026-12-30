import { describe, expect, it } from 'vitest';
import {
  EXPLODED_GAP,
  flightPoint,
  LAYER_COUNT,
  layerHeight,
  REST_GAP,
} from '../../apps/web/src/components/three/scene-math.ts';

const layers = Array.from({ length: LAYER_COUNT }, (_, index) => index);

describe('3D stack layout', () => {
  it('rests with the lid on top and the board at the bottom, evenly spaced', () => {
    const heights = layers.map((index) => layerHeight(index, 0, 1));
    expect(heights[1]! - heights[0]!).toBeCloseTo(REST_GAP);
    expect(heights[2]! - heights[1]!).toBeCloseTo(REST_GAP);
  });

  it('drops every layer from above during the entrance and lands exactly at rest', () => {
    for (const index of layers) {
      expect(layerHeight(index, 0, 0)).toBeGreaterThan(layerHeight(index, 0, 1) + 1);
      expect(layerHeight(index, 0, 7)).toBeCloseTo(layerHeight(index, 0, 1));
    }
  });

  it('opens the layers without ever going past the open position', () => {
    const gap = (spread: number) => layerHeight(2, spread, 1) - layerHeight(1, spread, 1);
    expect(gap(1)).toBeCloseTo(EXPLODED_GAP);
    expect(gap(4)).toBeCloseTo(EXPLODED_GAP);
    expect(gap(-2)).toBeCloseTo(REST_GAP);
  });
});

describe('paper plane flight', () => {
  const route = { radiusX: 4, radiusZ: 3, height: 1, bob: 0.4, speed: 0.5, phase: 1 };

  it('stays on its oval and keeps within the bobbing height', () => {
    for (let time = 0; time < 30; time += 1.7) {
      const point = flightPoint(route, time);
      expect((point.x / route.radiusX) ** 2 + (point.z / route.radiusZ) ** 2).toBeCloseTo(1);
      expect(Math.abs(point.y - route.height)).toBeLessThanOrEqual(route.bob + 1e-9);
    }
  });

  it('moves as time passes', () => {
    expect(flightPoint(route, 0).x).not.toBeCloseTo(flightPoint(route, 2).x);
  });
});
