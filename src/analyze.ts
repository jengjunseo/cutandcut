import { createEngine, files } from './engine';
import type { Project } from './model';
import type { Cue } from './smart';
import Whisper from './whisper.worker?worker';

export function analyze(
  p: Project,
  trackId: string,
  language: string,
  signal: AbortSignal,
  report: (message: string) => void,
) {
  const clips = p.clips.filter((c) => c.trackId === trackId);
  const start = Math.min(...clips.map((c) => c.start)),
    end = Math.max(...clips.map((c) => c.start + c.duration));
  const sources = p.assets
    .filter((a) => clips.some((c) => c.assetId === a.id))
    .map((a) => ({ id: a.id, file: files.get(a.id) }));
  if (!clips.length || sources.some((s) => !s.file))
    throw new Error('분석할 오디오 원본을 연결하세요.');
  const project = {
    ...p,
    masterVolume: 1,
    tracks: p.tracks.map((t) => ({ ...t, solo: t.id === trackId, muted: false })),
    clips: p.clips.filter((c) => c.kind !== 'audio' || c.trackId === trackId),
  };
  return new Promise<{ levels: number[]; start: number; cues: Cue[]; peak: number }>(
    (resolve, reject) => {
      const decoder = createEngine();
      let speech: Worker | undefined,
        done = false,
        peak = 0;
      const levels: number[] = [],
        cues: Cue[] = [];
      function stop() {
        signal.removeEventListener('abort', cancel);
        decoder.terminate();
        speech?.terminate();
      }
      function fail(message: string) {
        stop();
        reject(new Error(message));
      }
      function cancel() {
        fail('작업이 취소되었습니다.');
      }
      function next() {
        if (!done) {
          decoder.postMessage('next');
          return;
        }
        stop();
        if (!peak) reject(new Error('오디오가 들리지 않습니다. 선택한 트랙의 음량을 확인하세요.'));
        else resolve({ levels, start, cues, peak });
      }
      if (signal.aborted) return cancel();
      signal.addEventListener('abort', cancel, { once: true });
      decoder.onerror = () => fail('오디오를 분석할 수 없습니다.');
      decoder.onmessage = ({ data }) => {
        if (data.error) return fail(data.error);
        done = data.done;
        peak = data.peak;
        levels.push(...data.levels);
        report(
          (language ? '음성 인식' : '음량 분석') + ' · ' + Math.round(data.progress * 100) + '%',
        );
        if (!language || !data.levels.some((db: number) => db > -55)) return next();
        try {
          if (!speech) {
            speech = new Whisper();
            report('Whisper 준비 중…');
            speech.onerror = () => fail('음성 인식 모듈을 시작하지 못했습니다.');
            speech.onmessage = ({ data }) => {
              if (data.error) return fail(data.error);
              if (data.progress !== undefined) {
                report('모델 파일 준비 중 · ' + data.progress + '%');
                return;
              }
              cues.push(...data.cues);
              next();
            };
          }
          speech.postMessage({ pcm: data.pcm, start: data.start, language }, [data.pcm.buffer]);
        } catch {
          fail('음성 인식을 시작하지 못했습니다.');
        }
      };
      try {
        decoder.postMessage({
          type: 'speech-blocks',
          project,
          sources,
          start,
          end,
          transcribe: !!language,
        });
      } catch {
        fail('오디오 원본을 읽을 수 없습니다.');
      }
    },
  );
}
