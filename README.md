# Homebridge Imou Plugin

A Homebridge plugin for integrating Imou cameras into Apple HomeKit. It finds your cameras on the local network by their serial number and shows them in the Home app, with no Imou account and no cloud.

## Features

- 🏠 **HomeKit Integration**: Your Imou cameras in the Home app, with live view and snapshots
- 📹 **Camera Support**: Live view with sound for Imou cameras (Wi-Fi and wired), straight from the camera over RTSP
- ⚡ **Fast Live View**: Plug-in cameras stay connected, so live view and snapshots start from a picture already in memory
- 🔋 **Battery Cameras**: Connect only while you're watching, so the battery isn't drained
- 🔍 **Found by Serial Number**: No IP addresses to set up, even when the router gives a camera a new one
- 🔒 **Local Only**: No Imou account to enter, and video never leaves your network
- 🎯 **Easy Configuration**: Simple setup through Homebridge UI

Motion alerts, HomeKit Secure Video and moving the camera aren't supported yet.

## Supported Devices

### Cameras
- Imou IP cameras with RTSP support. Many plug-in models have it; battery ones often don't
- Indoor and outdoor cameras
- PTZ (Pan-Tilt-Zoom) cameras, for live view
- Dual-lens cameras, with one camera in HomeKit per lens

Tested with an Imou IPC-S7X, which has two lenses. If you try it with another model, please [say how it went](https://github.com/viguza/homebridge-imou/issues).

## Prerequisites

- [Homebridge](https://homebridge.io/) v1.8.0 or higher
- Node.js v22, v24 or v26
- Each camera's serial number and safety code, from its label
- The cameras on the same network as Homebridge

## Installation

### Method 1: Homebridge UI (Recommended)
1. Open Homebridge UI
2. Go to the "Plugins" tab
3. Search for "Imou"
4. Click "Install" on the `@viguza/homebridge-imou` plugin

### Method 2: Command Line
```bash
npm install -g @viguza/homebridge-imou
```

## Device Setup

Before using the plugin, find these on each camera's label (they're also in the Imou Life app, in the camera's details):

1. The **serial number** (SN)
2. The **safety code**. Uppercase and lowercase matter

If the camera has an RTSP or ONVIF switch in the Imou Life app, turn it on.

> **Note**: The plugin reads the camera's video over RTSP. Without it, you won't be able to view the camera feed in HomeKit.

## Configuration

### Basic Configuration

Add the following to your Homebridge `config.json` file:

```json
{
  "platforms": [
    {
      "platform": "Imou",
      "name": "Imou",
      "cameras": [
        {
          "deviceName": "Garage",
          "serial": "ABCD1234567890",
          "username": "admin",
          "code": "L2AB34CD"
        }
      ]
    }
  ]
}
```

### Configuration Options

| Option | Type | Required | Description |
|--------|------|----------|-------------|
| `platform` | string | Yes | Must be "Imou" |
| `name` | string | No | Platform name (default: "Imou") |
| `cameras` | array | No | Array of camera configurations |

### Camera Configuration

| Option | Type | Required | Description |
|--------|------|----------|-------------|
| `serial` | string | Yes | Camera serial number, from its label. The camera is found on your network with it |
| `username` | string | Yes | Camera username (usually "admin") |
| `code` | string | Yes | Camera safety code, from its label |
| `deviceName` | string | No | Name in the Home app. Leave it empty to use the camera's model. You can also rename it in the Home app |
| `dualCamera` | boolean | No | Enable for cameras with two lenses. Each lens gets its own camera accessory, named "… - Camera 1" and "… - Camera 2" (default: false) |
| `ip` | string | No | Advanced. Only if the camera can't be found, for example because it's on another network. See [Camera Not Found](#camera-not-found) |
| `batteryPowered` | boolean | No | Advanced. Connects only while you're watching, so the battery isn't drained. Live view takes longer to start (default: false) |

Only the cameras you add are used.

## How Cameras Are Found

Imou cameras answer the search that Dahua, who makes them, uses in its own tools: a UDP broadcast on port 37810. The plugin sends it on each of Homebridge's networks and picks the camera whose serial number matches. It searches again whenever a connection fails, so a camera that gets a new address from the router is found again on its own.

The video then comes from the camera's RTSP stream, in Dahua's format:

```text
rtsp://admin:SAFETY_CODE@192.168.1.50:554/cam/realmonitor?channel=1&subtype=0
```

The second lens of a dual camera is `channel=2`.

## Usage

### In HomeKit
1. Open the Home app on your iOS device
2. Your Imou cameras will appear as accessories
3. Tap on cameras to view live streams
4. Set up automations and scenes as needed

### Voice Control
- "Hey Siri, show me the front door camera"

## Troubleshooting

### Common Issues

#### Camera Not Found
The search only reaches the network Homebridge is on. If the log says that no camera answered:
- Check the serial number. The log lists the cameras that did answer
- Connect the camera and Homebridge to the same network, not to a guest one or another VLAN
- In Docker, use host networking

If it still doesn't appear, reserve an address for the camera in your router and enter it as `ip`.

#### Camera Not Showing Video
- "the camera rejected the safety code": check `code` in the plugin settings, including uppercase and lowercase. If you set a device password in Imou Life, try that one
- "isn't offering RTSP": turn on RTSP or ONVIF in the Imou Life app, if your model has it
- Check that the camera is on and connected to the network
- To check the camera itself, open the RTSP URL above in [VLC](https://www.videolan.org) as a network stream

The plugin keeps trying a camera it can't reach, and says why once in the log (`Can't connect to …, will keep trying`).

#### "streams HEVC video, which HomeKit can't play"
HomeKit live view only plays H.264. Some cameras stream H.265/HEVC, so the plugin converts their live view to H.264 with ffmpeg. This works, but uses noticeably more CPU than passing H.264 through, which can matter on a Raspberry Pi or with several cameras. If the Imou Life app lets you set the camera's video encoding to H.264, doing so avoids the conversion

#### "The bundled ffmpeg from ffmpeg-for-homebridge is missing"
The plugin ships ffmpeg through the `ffmpeg-for-homebridge` package, which downloads it in an npm install script. Newer npm versions can skip install scripts unless they're approved, leaving the plugin without its ffmpeg. If this warning appears:
- The plugin falls back to a system-installed `ffmpeg` if there is one (a warning). With no ffmpeg at all (an error), live view and snapshots won't work
- To restore the bundled ffmpeg, run this from your Homebridge storage folder (usually `/var/lib/homebridge`, or `~/.homebridge`), then restart Homebridge:
  ```bash
  npm install @viguza/homebridge-imou --allow-scripts=ffmpeg-for-homebridge
  ```
- Or install ffmpeg on the system (for example `sudo apt install ffmpeg` or `brew install ffmpeg`)

#### Live View or Snapshots Are Slow to Appear
The plugin keeps a stream open to each plug-in camera so live view and snapshots can start right away. For the first few seconds after a restart or a camera reconnecting, they have to wait for the camera instead.

If the connection drops, an open live view closes and has to be reopened, and the plugin reconnects on its own. If the camera also streams to an NVR or another app over RTSP and one of them stops working, the camera may have reached its connection limit. Please report the model if that happens.

Cameras with `batteryPowered` don't get this, since a permanent connection would drain them. For those, each view waits for the camera to connect and send its next full picture.

Staying connected uses constant local network traffic, typically a few Mbps per camera. It doesn't use your internet connection.

### Debug Mode

Enable debug mode for detailed logging:

1. Open Homebridge UI
2. Go to the plugin settings
3. Enable "Debug" mode
4. Check the logs for detailed information

### Getting Help

1. Check the [Issues](https://github.com/viguza/homebridge-imou/issues) page
2. Search for existing solutions
3. Create a new issue with:
   - Camera model
   - Configuration (without the safety code)
   - Error logs (camera usernames and safety codes in RTSP URLs are masked as `***:***` in the plugin's logs, but still review logs before sharing them)
   - Steps to reproduce

## Development

### Building from Source

```bash
git clone https://github.com/viguza/homebridge-imou.git
cd homebridge-imou
npm install
npm run build
```

### Running Tests

```bash
npm test
```

### Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for the development setup and pull request process, and [SECURITY.md](SECURITY.md) to report a vulnerability privately. This project follows a [Code of Conduct](CODE_OF_CONDUCT.md).

The streaming code follows [homebridge-ezviz](https://github.com/viguza/homebridge-ezviz), so fixes can be shared between the two plugins.

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for version history and updates.

## Disclaimer

⚠️ **Important Warnings**:

- There is no official documentation for how Imou cameras are found on the network, so the search is based on the one Dahua's own tools use. If Imou changes something, this plugin might break.
- This plugin is tested with a limited number of cameras. It may not cover every single Imou camera.
- The safety code is stored as plain text in Homebridge's `config.json`, like any plugin's settings.
- Use this plugin at your own risk.
- This plugin is not officially affiliated with Imou.

## License

This project is licensed under the Apache License 2.0 - see the [LICENSE](LICENSE) file for details.

## Support

If you find this plugin helpful, please consider:

- ⭐ Starring the repository
- 🐛 Reporting bugs and issues
- 💡 Suggesting new features
- 💰 [Supporting the project](https://paypal.me/viguza)

---

**Made with ❤️ for the Homebridge community**
