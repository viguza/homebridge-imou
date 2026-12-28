# Homebridge Imou

See your Imou cameras in Apple's Home app, with [Homebridge](https://homebridge.io).

> **Early version.** Tested with simulated cameras only so far. If you try it with a real one, please [say how it went](https://github.com/viguza/homebridge-imou/issues), with the camera's model.

- **Starts fast.** The plugin keeps each camera connected and remembers its latest picture, so live view doesn't wait for the camera.
- **Local.** Video goes straight from the camera to Homebridge. There's no Imou account to enter and no cloud.
- **Sound** in live view, if the camera sends it.

Motion alerts, HomeKit Secure Video and moving the camera aren't supported yet.

## What you need

- An Imou camera that supports **RTSP**. Many plug-in models do; battery ones often don't.
- Homebridge 1.8 or later, with Node.js 22, 24 or 26.

## Setup

1. Give the camera a fixed IP address in your router.
2. Find its **safety code**, on the camera's label.
3. If the camera has an RTSP or ONVIF switch in the Imou Life app, turn it on.
4. Check that it works: in [VLC](https://www.videolan.org), open this as a network stream, with your code and address:

   ```text
   rtsp://admin:SAFETY_CODE@192.168.1.50:554/cam/realmonitor?channel=1&subtype=0
   ```

5. Install `@viguza/homebridge-imou` and add the camera in the plugin settings.

## Settings

The Homebridge UI covers all of these. By hand, in `config.json`:

```json
{
  "platform": "Imou",
  "name": "Imou",
  "cameras": [
    { "name": "Garage", "ip": "192.168.1.50", "code": "SAFETY_CODE" }
  ]
}
```

| Setting | Default | |
|---|---|---|
| `name` | required | Shown in Home. Must be unique. Changing it adds the camera again as a new one |
| `ip` | required | The camera's address |
| `code` | required | The safety code. Uppercase and lowercase matter |
| `batteryPowered` | `false` | Connects only while you're watching, so the battery isn't drained. Live view starts more slowly |
| `stream` | `"main"` | `"sub"` uses the low resolution video, for weak Wi-Fi |
| `username` | `"admin"` | |
| `port` | `554` | |
| `channel` | `1` | For recorders and cameras with more than one lens |

## Good to know

- Staying connected uses constant local network traffic, typically a few Mbps per camera. It doesn't use your internet connection.
- H.264 video is passed on as it is. **H.265 has to be converted**, which takes much more CPU. If the app lets you choose, pick H.264.
- The safety code is stored as plain text in Homebridge's `config.json`, like any plugin's settings.

## License

[Apache 2.0](LICENSE). This project isn't affiliated with or endorsed by Imou.
