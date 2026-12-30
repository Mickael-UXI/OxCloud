/** Layout and motion of the 3D scene, kept free of the renderer so it can be tested. */

/** Board, circuit layer and lid. */
export const LAYER_COUNT = 3;
export const REST_GAP = 0.74;
export const EXPLODED_GAP = 1.45;

const DROP_HEIGHT = 3.5;
/** How much later each layer starts falling, as a share of the entrance. */
const DROP_STAGGER = 0.18;
const DROP_DURATION = 1 - DROP_STAGGER * (LAYER_COUNT - 1);

export const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

const easeOutCubic = (value: number) => 1 - (1 - value) ** 3;

/**
 * Height of a layer. `spread` opens the stack (0 to 1) and `intro` is the progress
 * of the entrance, during which the layers land one after the other.
 */
export function layerHeight(index: number, spread: number, intro: number): number {
  const gap = REST_GAP + (EXPLODED_GAP - REST_GAP) * clamp01(spread);
  const middle = (LAYER_COUNT - 1) / 2;
  const landed = easeOutCubic(clamp01((intro - index * DROP_STAGGER) / DROP_DURATION));
  return (index - middle) * gap + (1 - landed) * DROP_HEIGHT * (1 + index * 0.4);
}

export interface FlightRoute {
  radiusX: number;
  radiusZ: number;
  height: number;
  bob: number;
  speed: number;
  phase: number;
}

/** Position on an oval around the stack, rising and falling twice per lap. */
export function flightPoint(route: FlightRoute, time: number) {
  const angle = time * route.speed + route.phase;
  return {
    x: Math.cos(angle) * route.radiusX,
    y: route.height + Math.sin(angle * 2) * route.bob,
    z: Math.sin(angle) * route.radiusZ,
  };
}
