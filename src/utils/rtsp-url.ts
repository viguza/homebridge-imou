import { CameraConfig } from '../types/config.js';

/** Imou uses Dahua's URL format, here for the camera's first channel at full quality. */
export function getRtspUrl(cameraConfig: CameraConfig, ip: string): string {
  const username = encodeURIComponent(cameraConfig.username?.trim() || 'admin');
  const code = encodeURIComponent(cameraConfig.code.trim());
  return `rtsp://${username}:${code}@${ip}:554/cam/realmonitor?channel=1&subtype=0`;
}
