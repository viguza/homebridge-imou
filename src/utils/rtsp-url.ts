import { CameraConfig } from '../types/config.js';

/** Imou uses Dahua's URL format, at full quality. Each lens of a dual camera is a channel. */
export function getRtspUrl(cameraConfig: CameraConfig, ip: string, channel = 1): string {
  const username = encodeURIComponent(cameraConfig.username?.trim() || 'admin');
  const code = encodeURIComponent(cameraConfig.code.trim());
  return `rtsp://${username}:${code}@${ip}:554/cam/realmonitor?channel=${channel}&subtype=0`;
}
