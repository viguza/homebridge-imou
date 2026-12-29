import { CameraConfig } from '../types/config.js';

/** Imou uses Dahua's URL format. `subtype` 0 is full quality and 1 the low resolution stream. */
export function getRtspUrl(cameraConfig: CameraConfig, ip: string): string {
  const username = encodeURIComponent(cameraConfig.username?.trim() || 'admin');
  const code = encodeURIComponent(cameraConfig.code!.trim());
  const subtype = cameraConfig.stream === 'sub' ? 1 : 0;
  return `rtsp://${username}:${code}@${ip}:${cameraConfig.port || 554}` +
    `/cam/realmonitor?channel=${cameraConfig.channel || 1}&subtype=${subtype}`;
}
