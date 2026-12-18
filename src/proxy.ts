import { holdExportFile, removeExportFile } from './export-files';
import ProxyWorker from './proxy.worker?worker';
export type ProxySource = { id: string; original: File; file: File; release: () => void };

export async function createProxy(
  original: File,
  signal: AbortSignal,
  report: (n: number) => void,
) {
  if (!navigator.storage?.getDirectory) throw new Error('기기 저장소를 사용할 수 없습니다.');
  const id = crypto.randomUUID();
  const unlock = await holdExportFile(id);
  const release = () => {
    unlock();
    void removeExportFile(id);
  };
  try {
    const file = await new Promise<File>((resolve, reject) => {
      const worker = new ProxyWorker();
      function stop() {
        worker.terminate();
        signal.removeEventListener('abort', cancel);
      }
      function cancel() {
        stop();
        reject(new Error('프록시 생성을 취소했습니다.'));
      }
      if (signal.aborted) return cancel();
      signal.addEventListener('abort', cancel, { once: true });
      worker.onmessage = ({ data }) => {
        if (data.progress !== undefined) return report(Math.round(100 * data.progress));
        stop();
        if (data.file) resolve(data.file);
        else reject(new Error(data.error));
      };
      worker.onerror = () => {
        stop();
        reject(new Error('프록시를 만들 수 없습니다.'));
      };
      worker.postMessage({ id, file: original });
    });
    return { id, original, file, release };
  } catch (e) {
    release();
    throw e;
  }
}
