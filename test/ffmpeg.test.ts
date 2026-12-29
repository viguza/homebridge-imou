import { describe, expect, it } from '@jest/globals';
import { explain, lastLine, parseStreamInfo } from '../src/utils/ffmpeg.js';
import { redactCredentials } from '../src/utils/sanitize.js';

describe('parseStreamInfo', () => {
  it('finds the video format and sound', () => {
    expect(parseStreamInfo('  Stream #0:0: Video: hevc (Main), yuv420p\n  Stream #0:1: Audio: aac (LC), 16000 Hz'))
      .toEqual({ videoCodec: 'hevc', hasAudio: true });
  });

  it('handles a camera that sent nothing', () => {
    expect(parseStreamInfo('Connection refused')).toEqual({ videoCodec: null, hasAudio: false });
  });
});

describe('errors', () => {
  it('skips the progress line', () => {
    expect(lastLine('Something broke\nframe= 10 speed=1x\r\n')).toBe('Something broke');
  });

  it.each([
    ['Server returned 401 Unauthorized (authorization failed)', 'safety code'],
    ['Connection refused', 'Turn on RTSP'],
    ['Connection timed out', 'camera is on'],
  ])('explains "%s"', (reason, advice) => {
    expect(explain(reason)).toContain(advice);
  });

  it('never shows the safety code', () => {
    expect(redactCredentials('rtsp://admin:L2AB34CD@192.168.1.50:554/cam')).toBe('rtsp://***:***@192.168.1.50:554/cam');
  });
});
