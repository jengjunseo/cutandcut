// Only this optional worker loads third-party model code. It receives a mono block, never a File.
const endpoint =
  'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.2/dist/transformers.min.js';
type Recognizer = (
  pcm: Float32Array,
  options: Record<string, unknown>,
) => Promise<{
  text: string;
  chunks?: { timestamp: [number, number | null]; text: string }[];
}>;
let recognize: Recognizer | undefined;
self.onmessage = async ({ data }) => {
  try {
    if (!recognize) {
      const { pipeline, env } = await import(/* @vite-ignore */ endpoint);
      env.allowLocalModels = false;
      env.backends.onnx.wasm.numThreads = 1;
      recognize = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-tiny', {
        device: 'wasm',
        dtype: 'q8',
        progress_callback: (v: { status: string; progress: number }) => {
          if (v.status === 'progress') self.postMessage({ progress: Math.floor(v.progress) });
        },
      });
    }
    const out = await recognize!(data.pcm, {
      language: data.language,
      task: 'transcribe',
      return_timestamps: true,
    });
    const chunks = out.chunks?.length ? out.chunks : [{ timestamp: [0, null], text: out.text }];
    const length = data.pcm.length / 16000;
    self.postMessage({
      cues: chunks
        .map((c) => ({
          start: data.start + Math.round(Math.max(0, c.timestamp[0] || 0) * 1e6),
          end: data.start + Math.round(Math.min(length, c.timestamp[1] ?? length) * 1e6),
          text: c.text.trim(),
        }))
        .filter((c) => c.text && c.end > c.start),
    });
  } catch {
    self.postMessage({
      error:
        '음성 모델을 실행하지 못했습니다. 네트워크와 메모리를 확인하거나 자막 탭에서 SRT를 가져오세요.',
    });
  }
};
export {};
