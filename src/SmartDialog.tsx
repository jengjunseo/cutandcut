import { createProxy, type ProxySource } from './proxy';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Sparkles,
  X,
  Play,
  Check,
  Video,
  AudioLines,
  Captions,
  Scissors,
  Music2,
} from 'lucide-react';
import { type Project, duration, seconds, timecode, tick } from './model';
import { analyze } from './analyze';
import {
  addCues,
  compactTime,
  lowerMusic,
  quietRanges,
  rippleRanges,
  total,
  union,
  type Cue,
} from './smart';
import { AudioMixer, MediaPool } from './media';
import { files } from './engine';
import './smart.css';

const modes = ['무음 제거', '음악 조절', '자동 자막', '대본 편집', '프록시'];
type Props = {
  proxy?: ProxySource;
  setProxy: (source?: ProxySource) => void;
  p: Project;
  time: number;
  close: () => void;
  apply: (p: Project, t: number) => void;
  importMedia: () => void;
};
type Scan = Awaited<ReturnType<typeof analyze>>;
const label = (v: number) => seconds(v).toFixed(2) + '초';

export default function SmartDialog({
  proxy,
  setProxy,
  p,
  time,
  close,
  apply,
  importMedia,
}: Props) {
  const videos = p.assets.filter(
    (a) => a.kind === 'video' && files.has(a.id) && a.videoStart === 0,
  );
  const [origin, setOrigin] = useState(videos[0]?.id ?? '');
  async function makeProxy() {
    const file = files.get(origin);
    if (!file) return;
    const token = new AbortController();
    abort.current = token;
    setBusy('저해상도 영상 생성 중…');
    setError('');
    try {
      const next = await createProxy(file, token.signal, (n) =>
        setBusy('프록시 생성 · ' + n + '%'),
      );
      if (token.signal.aborted) {
        next.release();
        return;
      }
      setProxy(next);
    } catch (e) {
      if (!token.signal.aborted) setError((e as Error).message);
    } finally {
      if (!token.signal.aborted) setBusy('');
    }
  }
  const ref = useRef<HTMLDialogElement>(null);
  const tracks = p.tracks.filter(
    (t) => t.kind === 'audio' && p.clips.some((c) => c.trackId === t.id),
  );
  const [voice, setVoice] = useState(tracks[0]?.id ?? ''),
    [music, setMusic] = useState(tracks[1]?.id ?? '');
  const [mode, setMode] = useState(
    !tracks.length && p.clips.some((c) => c.textRole === 'caption') ? 3 : 0,
  );
  const [db, setDb] = useState(-38),
    [length, setLength] = useState(0.7),
    [pad, setPad] = useState(0.12);
  const [attenuation, setAttenuation] = useState(12),
    [language, setLanguage] = useState('korean');
  const [scan, setScan] = useState<Scan>(),
    [busy, setBusy] = useState(''),
    [error, setError] = useState('');
  const [skip, setSkip] = useState<Set<number>>(new Set()),
    [generated, setGenerated] = useState<Cue[]>([]);
  const abort = useRef<AbortController | null>(null),
    audio = useRef<AudioContext | null>(null);
  const [limit, setLimit] = useState(60);
  function silence() {
    const ctx = audio.current;
    audio.current = null;
    if (ctx && ctx.state !== 'closed') void ctx.close();
  }
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => {
      el.close();
      abort.current?.abort();
      silence();
    };
  }, []);
  function reset() {
    setSkip(new Set());
    setError('');
    setLimit(60);
    silence();
  }
  function cancel() {
    abort.current?.abort();
    setBusy('');
  }
  async function run() {
    reset();
    const token = new AbortController();
    abort.current = token;
    setBusy('원본 읽는 중…');
    try {
      const data = await analyze(p, voice, mode === 2 ? language : '', token.signal, setBusy);
      if (token.signal.aborted) return;
      setScan(data);
      if (mode === 2) {
        setGenerated(data.cues);
        if (!data.cues.length) setError('인식된 문장이 없습니다. 트랙과 언어를 확인하세요.');
      }
    } catch (e) {
      if (!token.signal.aborted) setError((e as Error).message);
    } finally {
      if (!token.signal.aborted) setBusy('');
    }
  }
  const areas = useMemo(
    () =>
      p.clips
        .filter((c) => c.trackId === voice)
        .map((c) => ({ start: c.start, end: c.start + c.duration })),
    [p, voice],
  );
  const rows = useMemo<Cue[]>(() => {
    if (mode === 4) return [];
    if (mode === 3)
      return p.clips
        .filter((c) => c.textRole === 'caption' && c.text)
        .sort((a, b) => a.start - b.start)
        .map((c) => ({ start: c.start, end: c.start + c.duration, text: c.text!.text }));
    if (mode === 2) return generated;
    if (!scan) return [];
    const levels = mode === 0 ? scan.levels : scan.levels.map((v) => -v);
    return quietRanges(
      levels,
      scan.start,
      areas,
      mode === 0 ? db : -db,
      mode === 0 ? tick(length) : 100000,
      mode === 0 ? tick(pad) : 0,
      p.fps,
    ).map((r) => ({ ...r, text: mode === 0 ? '무음' : '음성' }));
  }, [p, mode, db, length, pad, generated, scan, areas]);
  const selected = rows.filter((_, i) => (mode === 3 ? skip.has(i) : !skip.has(i)));
  const cuts = union(selected);
  const cutting = mode === 0 || mode === 3;
  function confirm() {
    try {
      if (cutting) apply(rippleRanges(p, cuts), compactTime(time, cuts));
      else if (mode === 1) apply(lowerMusic(p, music, cuts, attenuation), time);
      else apply(addCues(p, selected), time);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function listen(c: Cue) {
    silence();
    const ctx = new AudioContext({ sampleRate: 48000 });
    audio.current = ctx;
    const pool = new MediaPool();
    for (const [id, file] of files) pool.register(id, file);
    const mixer = new AudioMixer(p, pool);
    try {
      const begin = Math.max(0, c.start - 400000);
      const n = Math.ceil(Math.min(5, seconds(c.end + 400000 - begin)) * 48000);
      const block = await mixer.block(Math.floor(seconds(begin) * 48000), n);
      if (ctx !== audio.current) return;
      const buffer = ctx.createBuffer(2, n, 48000);
      for (let k = 0; k < 2; k++) {
        const channel = buffer.getChannelData(k);
        for (let j = 0; j < n; j++) channel[j] = block[2 * j + k];
      }
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.onended = () => {
        source.disconnect();
        if (ctx === audio.current) silence();
      };
      source.start();
    } catch {
      setError('원본 오디오를 재생하지 못했습니다.');
      if (ctx === audio.current) silence();
    } finally {
      await mixer.close();
      pool.close();
    }
  }
  const ready = mode === 3 || !!voice;
  return (
    <dialog
      className="smart"
      role="dialog"
      ref={ref}
      aria-label="스마트 편집"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
      onDrop={(e) => {
        e.stopPropagation();
        e.preventDefault();
      }}
    >
      <header>
        <Sparkles size={20} />
        <strong>스마트 편집</strong>
        <button aria-label="스마트 편집 닫기" onClick={close}>
          <X size={20} />
        </button>
      </header>
      <nav>
        {[AudioLines, Music2, Captions, Scissors, Video].map((Icon, i) => (
          <button
            key={i}
            disabled={!!busy}
            aria-pressed={mode === i}
            onClick={() => {
              reset();
              setMode(i);
            }}
          >
            <Icon size={17} />
            {modes[i]}
          </button>
        ))}
      </nav>
      <section>
        {mode === 4 ? (
          <div className="proxy-box">
            <h3>가벼운 미리보기</h3>
            <p>
              선택한 영상 하나를 긴 변 640px 이하로 변환해 이 프로젝트를 여는 동안 사용합니다.
              원본으로 내보내며 별도의 임시 저장 공간이 필요합니다.
            </p>
            {proxy && (
              <p>
                사용 중 · {proxy.original.name}{' '}
                <button className="secondary" disabled={!!busy} onClick={() => setProxy()}>
                  원본으로 복귀
                </button>
              </p>
            )}
            {videos.length ? (
              <fieldset disabled={!!busy}>
                <label>
                  영상 원본
                  <select value={origin} onChange={(e) => setOrigin(e.target.value)}>
                    {videos.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>
              </fieldset>
            ) : (
              <p>시작 시각이 0초인 영상 원본을 추가하세요.</p>
            )}
            <div className="smart-row">
              {busy ? (
                <>
                  {busy}
                  <button onClick={cancel}>취소</button>
                </>
              ) : (
                <button
                  className="primary"
                  disabled={!origin || proxy?.original === files.get(origin)}
                  onClick={makeProxy}
                >
                  프록시 만들기
                </button>
              )}
            </div>
          </div>
        ) : !ready ? (
          <div className="smart-empty">
            <AudioLines size={32} />
            <h3>먼저 타임라인에 음성을 추가하세요</h3>
            <p>소리가 있는 영상이나 오디오 파일을 사용할 수 있어요.</p>
            <button className="primary" onClick={importMedia}>
              미디어 가져오기
            </button>
          </div>
        ) : (
          <>
            <fieldset disabled={!!busy}>
              {mode !== 3 && (
                <label>
                  음성 트랙
                  <select
                    value={voice}
                    onChange={(e) => {
                      reset();
                      setVoice(e.target.value);
                      setScan(undefined);
                      setGenerated([]);
                      setMusic(tracks.find((t) => t.id !== e.target.value)?.id ?? '');
                    }}
                  >
                    {tracks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {mode === 1 && (
                <>
                  <label>
                    배경음악
                    <select value={music} onChange={(e) => setMusic(e.target.value)}>
                      {!music && <option value="">다른 오디오 트랙 필요</option>}
                      {tracks
                        .filter((t) => t.id !== voice)
                        .map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    줄일 음량
                    <select value={attenuation} onChange={(e) => setAttenuation(+e.target.value)}>
                      {[6, 9, 12, 15, 18, 24].map((v) => (
                        <option key={v} value={v}>
                          −{v} dB
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              {mode < 2 && (
                <label>
                  감지 기준
                  <select
                    value={db}
                    onChange={(e) => {
                      reset();
                      setDb(+e.target.value);
                    }}
                  >
                    {[-55, -48, -42, -38, -32, -26, -20].map((v) => (
                      <option key={v} value={v}>
                        {v} dB
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {mode === 0 && (
                <>
                  <label>
                    최소 무음
                    <select
                      value={length}
                      onChange={(e) => {
                        reset();
                        setLength(+e.target.value);
                      }}
                    >
                      {[0.4, 0.7, 1, 1.5, 2, 3].map((v) => (
                        <option key={v} value={v}>
                          {v}초
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    앞뒤 여백
                    <select
                      value={pad}
                      onChange={(e) => {
                        reset();
                        setPad(+e.target.value);
                      }}
                    >
                      {[0, 0.06, 0.12, 0.18].map((v) => (
                        <option key={v} value={v}>
                          {v}초
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              {mode === 2 && (
                <label>
                  음성 언어
                  <select
                    value={language}
                    onChange={(e) => {
                      reset();
                      setLanguage(e.target.value);
                      setGenerated([]);
                    }}
                  >
                    <option value="korean">한국어</option>
                    <option value="english">English</option>
                    <option value="japanese">日本語</option>
                  </select>
                </label>
              )}
            </fieldset>
            <p>
              {
                [
                  '기준보다 조용한 구간을 찾습니다. 재생 버튼으로 앞뒤 소리를 확인하세요.',
                  '음성 트랙의 소리가 클 때만 음악을 부드럽게 낮춥니다. 기존 자동 음량은 교체됩니다.',
                  '실행 시 jsDelivr와 Hugging Face에서 모듈과 Whisper tiny 모델을 받습니다. 음성 인식은 기기에서 진행하며 문장은 적용 전에 수정할 수 있어요.',
                  '잘라낼 문장을 선택하세요. 자막 탭에서 SRT 또는 VTT를 가져올 수도 있어요.',
                ][mode]
              }
            </p>
            {busy ? (
              <div role="status" className="smart-row">
                {busy}
                <button className="secondary" onClick={cancel}>
                  취소
                </button>
              </div>
            ) : (
              mode !== 3 &&
              (mode === 2 || !scan) && (
                <button className="primary" onClick={run}>
                  {mode === 2 ? '모델 불러오기 · 자막 생성' : '오디오 분석'}
                </button>
              )
            )}
            {!busy && rows.length > 0 && (
              <>
                <div className="smart-row">
                  <b>
                    {rows.length}개 중 {selected.length}개 선택
                  </b>
                  <button
                    className="secondary"
                    onClick={() =>
                      setSkip(
                        selected.length === rows.length
                          ? mode === 3
                            ? new Set()
                            : new Set(rows.map((_, i) => i))
                          : mode === 3
                            ? new Set(rows.map((_, i) => i))
                            : new Set(),
                      )
                    }
                  >
                    {selected.length === rows.length ? '전체 해제' : '전체 선택'}
                  </button>
                </div>
                {rows.slice(0, limit).map((c, i) => (
                  <div className="smart-cue" key={i}>
                    <label>
                      <input
                        type="checkbox"
                        aria-label={i + 1 + '번 구간'}
                        checked={mode === 3 ? skip.has(i) : !skip.has(i)}
                        onChange={() => {
                          const s = new Set(skip);
                          if (!s.delete(i)) s.add(i);
                          setSkip(s);
                        }}
                      />
                      <time>{timecode(c.start, p.fps)}</time>
                      {mode !== 2 && (
                        <span>{mode === 3 ? c.text : c.text + ' · ' + label(c.end - c.start)}</span>
                      )}
                    </label>
                    {mode === 2 && (
                      <input
                        aria-label={i + 1 + '번 자막'}
                        value={c.text}
                        onChange={(e) =>
                          setGenerated(
                            generated.map((v, j) => (j === i ? { ...v, text: e.target.value } : v)),
                          )
                        }
                      />
                    )}
                    <button aria-label={i + 1 + '번 구간 듣기'} onClick={() => void listen(c)}>
                      <Play size={16} />
                    </button>
                  </div>
                ))}
                {rows.length > limit && (
                  <button className="secondary" onClick={() => setLimit(limit + 60)}>
                    다음 구간 더 보기
                  </button>
                )}
              </>
            )}
            {!busy && !rows.length && (mode === 3 || (mode < 2 && scan)) && (
              <p>
                {mode === 3
                  ? '타임라인에 편집할 자막이 없습니다.'
                  : '감지된 구간이 없습니다. 감지 기준을 바꿔 보세요.'}
              </p>
            )}
          </>
        )}
      </section>
      {error && <div role="alert">{error}</div>}
      {ready && mode !== 4 && (
        <footer>
          <div>
            <b>
              {cutting
                ? label(duration(p)) + ' → ' + label(duration(p) - total(cuts))
                : selected.length + '개 구간'}
            </b>
            <small>
              {cutting
                ? '선택 범위를 모든 트랙에서 잘라냅니다.'
                : '적용 후 한 번에 취소할 수 있어요.'}
            </small>
          </div>
          <button
            className="primary"
            disabled={!selected.length || !!busy || (mode === 1 && !music)}
            onClick={confirm}
          >
            <Check size={16} />
            {cutting ? '잘라내기' : '적용'}
          </button>
        </footer>
      )}
    </dialog>
  );
}
