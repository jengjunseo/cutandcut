import { Input, BlobSource, ALL_FORMATS, Output, Mp4OutputFormat, Conversion } from 'mediabunny';
import { createExportOutput } from './export-output';

self.onmessage = async ({ data }) => {
  const input = new Input({ source: new BlobSource(data.file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('영상 트랙이 없습니다.');
    const handle = await (
      await (
        await navigator.storage.getDirectory()
      ).getDirectoryHandle('cyancut-export-temporary', { create: true })
    ).getFileHandle(data.id, { create: true });
    const sink = await createExportOutput({ id: data.id, handle }, 'mp4');
    try {
      const scale = Math.min(1, 640 / Math.max(track.displayWidth, track.displayHeight));
      const output = new Output({ target: sink.target, format: new Mp4OutputFormat() });
      const job = await Conversion.init({
        input,
        output,
        trim: { start: 0 },
        audio: { discard: true },
        video: {
          codec: 'avc',
          width: 2 * Math.max(1, Math.round((track.displayWidth * scale) / 2)),
          height: 2 * Math.max(1, Math.round((track.displayHeight * scale) / 2)),
          fit: 'contain',
          bitrate: 900000,
          forceTranscode: true,
          keyFrameInterval: 0.5,
        },
      });
      if (!job.isValid) throw new Error('프록시 인코더를 사용할 수 없습니다.');
      job.onProgress = (progress) => self.postMessage({ progress });
      await job.execute();
      const { file } = await sink.complete();
      if (!file?.size) throw new Error('빈 프록시 파일입니다.');
      self.postMessage({ file });
    } catch (e) {
      await sink.abort();
      throw e;
    }
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : '프록시 생성에 실패했습니다.' });
  } finally {
    input.dispose();
  }
};
