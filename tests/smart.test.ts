import { test, expect } from 'vitest';
import {
  addAsset,
  audioGain,
  duration,
  emptyProject,
  layers,
  tick,
  validateProject,
  type Asset,
} from '../src/model';
import { setPose } from '../src/automation';
import { quietRanges, rippleRanges, lowerMusic, addCues } from '../src/smart';
const asset: Asset = {
  id: 'a',
  name: 'a',
  size: 1,
  lastModified: 1,
  width: 320,
  height: 180,
  duration: tick(6),
  hasAudio: true,
  stored: false,
  container: 'mp4',
  kind: 'video',
  audioStart: 0,
  videoStart: 0,
};
const make = () => addAsset(emptyProject(), asset);
test('silence skips empty track gaps and keeps margins', () => {
  const rows = quietRanges(
    Array(300).fill(-80),
    0,
    [
      { start: 0, end: 2e6 },
      { start: 4e6, end: 6e6 },
    ],
    -38,
    700000,
    100000,
    30,
  );
  expect(rows).toEqual([
    { start: 100000, end: 1900000 },
    { start: 4100000, end: 5900000 },
  ]);
});
test('overlapping transcript cuts keep A/V links, times, work range and source offsets', () => {
  const p = addCues(make(), [
    { start: 1e6, end: 3e6, text: 'A' },
    { start: 4e6, end: 6e6, text: 'B' },
  ]);
  p.workRange = { start: 0, end: 6e6 };
  const r = rippleRanges(p, [
    { start: 1e6, end: 2e6 },
    { start: 1500000, end: 3e6 },
  ]);
  expect(duration(r)).toBe(4e6);
  expect(r.workRange?.end).toBe(4e6);
  expect(r.clips.filter((c) => c.sourceIn === 3e6)).toHaveLength(2);
  expect(r.clips.find((c) => c.text)?.start).toBe(2e6);
  expect(r.clips.filter((c) => c.text)).toHaveLength(1);
  expect(duration(p)).toBe(6e6);
});
test('locked linked audio blocks cuts', () => {
  const p = make();
  p.tracks[2].locked = true;
  expect(() => rippleRanges(p, [{ start: 1e6, end: 2e6 }])).toThrow(/잠금/);
});
test('automation interpolates and follows original after cuts', () => {
  const p = make(),
    v = p.clips.find((c) => c.kind === 'video')!;
  Object.assign(v, setPose(setPose(v, 0, { x: 0 }, true), 4e6, { x: 1, opacity: 0 }));
  expect(layers(p, 2e6)[0].clip.x).toBeCloseTo(0.5);
  const next = rippleRanges(p, [{ start: 1e6, end: 2e6 }]);
  expect(layers(next, 2e6)[0].alpha).toBeCloseTo(0.25);
  v.keys![0].at = NaN;
  expect(() => validateProject(p)).toThrow();
});
test('music ramps down and recovers', () => {
  const p = addAsset(make(), { ...asset, id: 'b', kind: 'audio' });
  const r = lowerMusic(p, p.tracks[3].id, [{ start: 1e6, end: 2e6 }], 12);
  const c = r.clips.find((c) => c.assetId === 'b')!;
  expect(audioGain(c, 1500000)).toBeCloseTo(0.251);
  expect(audioGain(c, 3e6)).toBe(1);
  expect(audioGain(c, 940000)).toBeCloseTo(0.6256);
});
