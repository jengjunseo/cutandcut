import {
  clipDefaults,
  duration,
  frameTick,
  id,
  normalize,
  validateProject,
  type Clip,
  type Project,
} from './model';
import { sourceAt, type Gain } from './automation';

export type Span = { start: number; end: number };
export type Cue = Span & { text: string };
export const total = (ranges: Span[]) => ranges.reduce((sum, r) => sum + r.end - r.start, 0);

export function union(input: Span[]): Span[] {
  const result: Span[] = [];
  for (const { start, end } of [...input].sort((a, b) => a.start - b.start)) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start)
      throw new Error('구간의 시작과 끝을 확인하세요.');
    const last = result.at(-1);
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else result.push({ start, end });
  }
  return result;
}
export function compactTime(time: number, ranges: Span[]) {
  return time - ranges.reduce((v, r) => v + Math.max(0, Math.min(time, r.end) - r.start), 0);
}
// Cut only the intersection with the chosen audio clips. Never treat an empty track as silence.
export function quietRanges(
  levels: number[],
  offset: number,
  regions: Span[],
  db: number,
  min: number,
  pad: number,
  fps: number,
) {
  const result: Span[] = [];
  const snap = (t: number) => frameTick(Math.round((t * fps) / 1e6), fps);
  let begin = -1;
  const areas = union(regions);
  let first = 0;
  for (let i = 0; i <= levels.length; i++) {
    if (i < levels.length && levels[i] < db) {
      if (begin < 0) begin = i;
      continue;
    }
    if (begin < 0) continue;
    const a = offset + begin * 20000,
      b = offset + i * 20000;
    while (first < areas.length && areas[first].end <= a) first++;
    for (let j = first; j < areas.length && areas[j].start < b; j++) {
      const left = Math.max(a, areas[j].start),
        right = Math.min(b, areas[j].end);
      if (right - left < min) continue;
      const start = Math.max(left, snap(left + pad)),
        end = Math.min(right, snap(right - pad));
      if (end - start >= frameTick(1, fps)) result.push({ start, end });
    }
    begin = -1;
  }
  return union(result);
}

export function rippleRanges(p: Project, input: Span[]): Project {
  const ranges = union(input);
  if (!ranges.length) return p;
  if (ranges.at(-1)!.end > duration(p)) throw new Error('프로젝트 밖의 구간입니다.');
  const next = structuredClone(p),
    links = new Map<string, string>();
  next.clips = [];
  const minimum = frameTick(1, p.fps);
  for (const c of p.clips) {
    const finish = c.start + c.duration;
    if (finish <= ranges[0].start) {
      next.clips.push(structuredClone(c));
      continue;
    }
    if (p.tracks.find((t) => t.id === c.trackId)?.locked)
      throw new Error('영향받는 트랙의 잠금을 먼저 해제하세요.');
    let cursor = c.start,
      shift = 0,
      part = 0;
    function keep(end: number) {
      if (end <= cursor) return;
      if (end - cursor < minimum)
        throw new Error('한 프레임보다 짧은 조각이 생깁니다. 구간을 조정하세요.');
      const piece = structuredClone(c);
      if (part++) piece.id = id();
      if (c.linkId && cursor > c.start) {
        const key = JSON.stringify([c.linkId, cursor]);
        if (!links.has(key)) links.set(key, id());
        piece.linkId = links.get(key);
      }
      piece.start = cursor - shift;
      piece.duration = end - cursor;
      piece.sourceIn = sourceAt(c, cursor);
      if (cursor !== c.start) {
        piece.fadeIn = 0;
        piece.transition = undefined;
      }
      if (end !== finish) piece.fadeOut = 0;
      next.clips.push(piece);
    }
    for (const r of ranges) {
      if (r.start >= finish) break;
      keep(Math.min(finish, r.start));
      cursor = Math.max(cursor, r.end);
      shift += r.end - r.start;
      if (cursor >= finish) break;
    }
    keep(finish);
  }
  if (!next.clips.length) throw new Error('전체 영상이 사라집니다. 남길 구간을 선택하세요.');
  if (next.workRange) {
    const start = compactTime(next.workRange.start, ranges),
      end = compactTime(next.workRange.end, ranges);
    next.workRange = end > start ? { start, end } : undefined;
  }
  return validateProject(normalize(next));
}

export function addCues(p: Project, cues: Cue[]) {
  const track = {
    id: id(),
    kind: 'visual' as const,
    name: '자동 자막',
    hidden: false,
    muted: false,
    locked: false,
  };
  const clips: Clip[] = [];
  let previous = 0;
  for (const cue of cues) {
    const start = Math.max(previous, cue.start),
      end = Math.min(duration(p), cue.end);
    if (!cue.text.trim() || end - start < frameTick(1, p.fps)) continue;
    clips.push({
      ...clipDefaults(),
      id: id(),
      kind: 'text',
      name: '자동 자막',
      trackId: track.id,
      sourceIn: 0,
      textRole: 'caption',
      start,
      duration: end - start,
      y: 0.82,
      text: {
        text: cue.text.trim(),
        size: Math.round(p.width / 34),
        align: 'center',
        color: '#ffffff',
        shadow: true,
        bold: true,
        outline: 1,
        background: '#17232c',
      },
    });
    previous = end;
  }
  if (!clips.length) throw new Error('저장할 자막이 없습니다.');
  return validateProject({ ...p, tracks: [track, ...p.tracks], clips: [...p.clips, ...clips] });
}

export function lowerMusic(p: Project, trackId: string, speech: Span[], db: number) {
  if (p.tracks.find((t) => t.id === trackId)?.locked)
    throw new Error('음악 트랙의 잠금을 해제하세요.');
  const windows = union(
    speech.map((r) => ({ start: Math.max(0, r.start - 120000), end: r.end + 280000 })),
  );
  const low = 10 ** (-db / 20);
  let changed = false;
  const clips = p.clips.map((c) => {
    if (c.trackId !== trackId || c.kind !== 'audio') return c;
    const duck: Gain[] = [];
    const add = (t: number, gain: number) => {
      const at = sourceAt(c, t);
      if (duck.at(-1)?.at === at) duck.pop();
      duck.push({ at, gain });
    };
    for (const w of windows) {
      if (w.end <= c.start || w.start >= c.start + c.duration) continue;
      if (w.start >= c.start) add(w.start, 1);
      add(w.start + 120000, low);
      add(w.end - 280000, low);
      if (w.end <= c.start + c.duration) add(w.end, 1);
    }
    if (duck.length) changed = true;
    return { ...c, duck };
  });
  if (!changed) throw new Error('음성과 음악이 겹치는 구간이 없습니다.');
  return validateProject({ ...p, clips });
}
