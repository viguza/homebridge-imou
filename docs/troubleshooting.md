# Troubleshooting

## Camera Not Found
The search only reaches the network Homebridge is on. If the log says that no camera answered:
- Check the serial number. The log lists the cameras that did answer
- Connect the camera and Homebridge to the same network, not to a guest one or another VLAN
- In Docker, use host networking

If it still doesn't appear, reserve an address for the camera in your router and enter it as `ip`, under Advanced.

## Camera Not Showing Video
- "the camera rejected the safety code": check `code` in the plugin settings, including uppercase and lowercase. If you set a device password in Imou Life, try that one
- "isn't offering RTSP": turn on RTSP or ONVIF in the Imou Life app, if your model has it
- Check that the camera is on and connected to the network
- To check the camera itself, open the RTSP URL from [How Cameras Are Found](configuration.md#how-cameras-are-found) in [VLC](https://www.videolan.org) as a network stream

The plugin keeps trying a camera it can't reach, and says why once in the log (`Can't connect to …, will keep trying`).

## No Motion Alerts
- Turn on motion detection in the Imou Life app, for each lens of a dual camera, and ONVIF if your model has a switch for it. Human and vehicle detection [aren't enough](configuration.md#motion-alerts)
- If the log says `motion detected` but the Home app doesn't notify you, check the camera's notification settings there, including the time and people conditions
- "the camera rejected the safety code": check `code` in the plugin settings and restart Homebridge. The plugin doesn't try again on its own, since that could lock the camera
- "can't receive motion alerts, will keep trying": the rest of the message says why
- Cameras with `batteryPowered` don't have motion alerts, since a permanent connection would drain them
- With debug mode on, the log lists every event the camera sends

## No Recordings
HomeKit Secure Video needs all of these:
- `enableHksv` turned on in the plugin settings, and Homebridge restarted
- A home hub (HomePod or Apple TV) and an iCloud+ plan
- Recording turned on for the camera in the Home app, under Recording Options
- [Motion alerts](#no-motion-alerts), which start each recording. Battery cameras don't have them

Cameras that stream H.265 are converted while they record, which uses more CPU. If a Raspberry Pi can't keep up, set the camera to H.264 in the Imou Life app, if it lets you.

## "streams HEVC video, which HomeKit can't play"
HomeKit live view only plays H.264. Some cameras stream H.265/HEVC, so the plugin converts their live view to H.264 with ffmpeg. This works, but uses noticeably more CPU than passing H.264 through, which can matter on a Raspberry Pi or with several cameras. If the Imou Life app lets you set the camera's video encoding to H.264, doing so avoids the conversion

## "The bundled ffmpeg from ffmpeg-for-homebridge is missing"
The plugin ships ffmpeg through the `ffmpeg-for-homebridge` package, which downloads it in an npm install script. Newer npm versions can skip install scripts unless they're approved, leaving the plugin without its ffmpeg. If this warning appears:
- The plugin falls back to a system-installed `ffmpeg` if there is one (a warning). With no ffmpeg at all (an error), live view and snapshots won't work
- To restore the bundled ffmpeg, run this from your Homebridge storage folder (usually `/var/lib/homebridge`, or `~/.homebridge`), then restart Homebridge:
  ```bash
  npm install @viguza/homebridge-imou --allow-scripts=ffmpeg-for-homebridge
  ```
- Or install ffmpeg on the system (for example `sudo apt install ffmpeg` or `brew install ffmpeg`)

## Live View or Snapshots Are Slow to Appear
The plugin keeps a stream open to each plug-in camera so live view and snapshots can start right away. For the first few seconds after a restart or a camera reconnecting, they have to wait for the camera instead.

If the connection drops, an open live view closes and has to be reopened, and the plugin reconnects on its own. If the camera also streams to an NVR or another app over RTSP and one of them stops working, the camera may have reached its connection limit. A dual camera uses one connection per lens. Please report the model if that happens.

Cameras with `batteryPowered` don't get this, since a permanent connection would drain them. For those, each view waits for the camera to connect and send its next full picture.

Staying connected uses constant local network traffic, typically a few Mbps per camera. It doesn't use your internet connection.

## Debug mode

Enable debug mode for detailed logging:

1. In the Homebridge UI, turn on Debug Mode for the plugin's child bridge, or for all of Homebridge
2. Restart it and reproduce the problem
3. Turn it off afterwards, since it makes the log grow quickly

## Still stuck?

Search the [existing issues](https://github.com/viguza/homebridge-imou/issues?q=is%3Aissue), and [open a new one](https://github.com/viguza/homebridge-imou/issues/new/choose) if yours isn't there. Include the camera model, your configuration without the safety code, and the log. The plugin masks camera credentials in RTSP URLs, but review the log before sharing it anyway.

[← Back to the README](../README.md)
