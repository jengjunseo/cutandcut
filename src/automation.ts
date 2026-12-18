import type { Clip } from './model';

export type Pose = Pick<Clip, 'x' | 'y' | 'rotation' | 'scale' | 'opacity'>;
export type Key = Pose & { at: number };
export type Gain = { at: number; gain: number };
export type Grade = { brightness: number; contrast: number; saturation: number };

export function sourceAt(c: Clip, t: number) {
  return c.sourceIn + Math.round(Math.max(0, Math.min(c.duration, t - c.start)) * (c.speed ?? 1));
}
function right<T extends { at: number }>(points: T[], t: number) {
  let a = 0,
    b = points.length;
  while (a < b) {
    const m = (a + b) >>> 1;
    if (points[m].at <= t) a = m + 1;
    else b = m;
  }
  return a;
}
export function duckGain(points: Gain[], t: number) {
  const i = right(points, t);
  const a = points[i - 1],
    b = points[i];
  if (!a) return b?.gain ?? 1;
  return b ? a.gain + ((b.gain - a.gain) * (t - a.at)) / (b.at - a.at) : a.gain;
}
export function poseAt(c: Clip, t: number): Clip {
  const points = c.keys;
  if (!points?.length) return c;
  const at = sourceAt(c, t),
    i = right(points, at);
  const a = points[Math.max(0, i - 1)],
    b = points[i] ?? a;
  const f = a === b ? 0 : (at - a.at) / (b.at - a.at);
  return {
    ...c,
    x: a.x + (b.x - a.x) * f,
    y: a.y + (b.y - a.y) * f,
    scale: a.scale + (b.scale - a.scale) * f,
    rotation: a.rotation + (b.rotation - a.rotation) * f,
    opacity: a.opacity + (b.opacity - a.opacity) * f,
  };
}
export function setPose(c: Clip, t: number, patch: Partial<Clip>, insert = false): Clip {
  const fields = ['x', 'y', 'scale', 'rotation', 'opacity'];
  if (!insert && (!c.keys?.length || !fields.some((k) => k in patch))) return { ...c, ...patch };
  const { x, y, scale, rotation, opacity } = { ...poseAt(c, t), ...patch };
  const at = sourceAt(c, t),
    keys = (c.keys ?? []).filter((k) => k.at !== at);
  keys.push({ x, y, rotation, scale, opacity, at });
  return { ...c, ...patch, keys: keys.sort((a, b) => a.at - b.at) };
}
export function validAutomation(c: Clip) {
  const ordered = (items: { at: number }[]) =>
    Array.isArray(items) &&
    items.every(
      (k, i) => k && Number.isSafeInteger(k.at) && k.at >= 0 && (!i || k.at > items[i - 1].at),
    );
  return (
    (c.grade === undefined ||
      (c.grade &&
        [c.grade.brightness, c.grade.contrast, c.grade.saturation].every(
          (n) => Number.isFinite(n) && n >= 0 && n <= 200,
        ))) &&
    (c.duck === undefined ||
      (ordered(c.duck) &&
        c.duck.every((k) => Number.isFinite(k.gain) && k.gain >= 0 && k.gain <= 1))) &&
    (c.keys === undefined ||
      (ordered(c.keys) &&
        c.keys.every(
          (k) =>
            [k.x, k.y, k.scale, k.rotation, k.opacity].every(Number.isFinite) &&
            k.opacity >= 0 &&
            k.opacity <= 1 &&
            k.scale > 0,
        )))
  );
}
