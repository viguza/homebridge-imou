# Homebridge Imou

See your Imou cameras in Apple's Home app, with [Homebridge](https://homebridge.io).

> **Early version.** Tested with simulated cameras only so far. If you try it with a real one, please [say how it went](https://github.com/viguza/homebridge-imou/issues), with the camera's model.

- **Starts fast.** The plugin keeps each camera connected and remembers its latest picture, so live view doesn't wait for the camera.
- **Local.** Video goes straight from the camera to Homebridge. There's no Imou account to enter and no cloud.
- **No addresses to set up.** Cameras are found on your network by their serial number, even if the router gives them a new address.
- **Sound** in live view, if the camera sends it.

Motion alerts, HomeKit Secure Video and moving the camera aren't supported yet.

## What you need

- An Imou camera that supports **RTSP**. Many plug-in models do; battery ones often don't.
- Homebridge 1.8 or later, with Node.js 22, 24 or 26.

## Setup

1. Find the **serial number** (SN) and the **safety code** on the camera's label.
2. If the camera has an RTSP or ONVIF switch in the Imou Life app, turn it on.
3. Install `@viguza/homebridge-imou` and add the camera in the plugin settings.

Only the cameras you add are used.

## Settings

The Homebridge UI covers all of these. By hand, in `config.json`:

```json
{
  "platform": "Imou",
  "name": "Imou",
  "cameras": [
    { "name": "Garage", "serial": "ABCD1234567890", "code": "SAFETY_CODE" }
  ]
}
```

| Setting | Default | |
|---|---|---|
| `name` | required | The name it starts with in Home |
| `serial` | required | The serial number, from the label |
| `code` | required | The safety code. Uppercase and lowercase matter |
| `batteryPowered` | `false` | Connects only while you're watching, so the battery isn't drained. Live view starts more slowly |
| `stream` | `"main"` | `"sub"` uses the low resolution video, for weak Wi-Fi |
| `ip` | found automatically | Only if the camera can't be found, see below |
| `username` | `"admin"` | |
| `port` | `554` | |
| `channel` | `1` | For recorders and cameras with more than one lens |

## If a camera isn't found

The search only reaches the network Homebridge is on. If the log says that no camera answered:

- Check the serial number. The log lists the cameras that did answer.
- Connect the camera and Homebridge to the same network, not to a guest one or another VLAN.
- In Docker, use host networking.

If it still doesn't appear, reserve an address for the camera in your router and enter it as `ip`. To check the camera itself, open this in [VLC](https://www.videolan.org) as a network stream:

```text
rtsp://admin:SAFETY_CODE@192.168.1.50:554/cam/realmonitor?channel=1&subtype=0
```

## Good to know

- Staying connected uses constant local network traffic, typically a few Mbps per camera. It doesn't use your internet connection.
- H.264 video is passed on as it is. **H.265 has to be converted**, which takes much more CPU. If the app lets you choose, pick H.264.
- The safety code is stored as plain text in Homebridge's `config.json`, like any plugin's settings.

## License

[Apache 2.0](LICENSE). This project isn't affiliated with or endorsed by Imou.
