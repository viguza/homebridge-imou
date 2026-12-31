<p align="center">
  <img src="assets/banner.png" alt="homebridge-imou: your Imou cameras in the Apple Home app" width="100%">
</p>

<p align="center">
  <a href="https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge"><img src="https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/homebridge/plugins/latest/assets/badges/@viguza/homebridge-imou.json&style=flat&logo=homebridge&logoColor=white&label=" alt="Certified by Homebridge"></a>
  <a href="https://www.npmjs.com/package/@viguza/homebridge-imou"><img src="https://img.shields.io/npm/v/%40viguza%2Fhomebridge-imou" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/@viguza/homebridge-imou"><img src="https://img.shields.io/npm/d18m/%40viguza%2Fhomebridge-imou" alt="npm downloads"></a>
  <a href="LICENSE"><img src="https://img.shields.io/npm/l/%40viguza%2Fhomebridge-imou" alt="License"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/configuration.md">Configuration</a> ·
  <a href="docs/troubleshooting.md">Troubleshooting</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

Imou cameras don't support Apple Home. This [Homebridge](https://homebridge.io/) plugin adds them to it, so you can watch them from the Home app and with Siri. It finds each camera on your network by its serial number, with no Imou account and no cloud.

## What you get

- 📹 **Live view and snapshots that open right away.** The plugin keeps a stream ready for each plug-in camera, so there's no wait for it to connect.
- 🚶 **Motion alerts.** Get notifications and run automations when a plug-in camera sees motion.
- 🎥 **HomeKit Secure Video.** Record to iCloud when something moves, including the seconds before it did.
- 🔊 **Sound.** Live view includes the camera's microphone.
- 🔍 **Found by serial number.** No IP addresses to set up, even when the router gives a camera a new one.
- 👀 **Dual-lens cameras.** Each lens appears as its own camera.
- 🔋 **Battery cameras.** Connect only while you're watching, so the battery isn't drained.
- 🔒 **Local only.** No Imou account to enter, and video never leaves your network, unless you turn on HomeKit Secure Video, which records to your iCloud.

## Quick start

**You need** Homebridge 1.8 or newer (2.x included) and Node.js 22, 24 or 26. Homebridge has to be on the same network as your cameras.

**1. Prepare each camera**

- Find its **serial number** (SN) and **safety code** on its label. They're also in the Imou Life app, in the camera's details.
- If the camera has an **RTSP** or **ONVIF** switch in the Imou Life app, turn it on.

**2. Install the plugin**

In the Homebridge UI, open **Plugins**, search for `imou` and install `@viguza/homebridge-imou`. Or from a terminal:

```bash
npm install -g @viguza/homebridge-imou
```

**3. Add your cameras**

In the plugin's settings, add each camera with its serial number and safety code. Uppercase and lowercase matter in the safety code. Restart Homebridge, and your cameras will show up in the Home app.

Every setting is explained in [Configuration](docs/configuration.md).

## Supported devices

| | Live view and snapshots | Opens right away |
|---|:---:|:---:|
| Indoor and outdoor cameras | ✅ | ✅ |
| Dual-lens cameras, such as the IPC-S7X | ✅ | ✅ |
| Battery cameras | ✅ | — |

- For dual-lens cameras, turn on **Dual Camera** in the camera's settings. Each lens appears as its own camera.
- For battery cameras, turn on **Battery Powered**, under Advanced.
- Cameras must support **RTSP**. Without it there's no video, and many battery models don't have it.
- Cameras that stream H.265 work too, but converting their video uses more CPU.
- Motion alerts need **ONVIF** and **motion detection** turned on in the Imou Life app, for each lens of a dual camera. Human and vehicle detection aren't enough. Battery cameras don't have them, since staying connected would drain the battery.
- To record video, turn on **Enable HomeKit Secure Video**. It needs a home hub (HomePod or Apple TV) and an iCloud+ plan, and doesn't work with battery cameras.
- Two-way audio and moving the camera aren't supported yet.

Tested with an Imou IPC-S7X. If your model works, or doesn't, [let us know](https://github.com/viguza/homebridge-imou/issues/new/choose).

## Something not working?

<details>
<summary><b>The camera isn't found</b></summary>

Check the serial number: the log lists the cameras that did answer. Homebridge and the camera have to be on the same network, not a guest one or another VLAN, and Docker needs host networking. [More about this](docs/troubleshooting.md#camera-not-found).
</details>

<details>
<summary><b>There's no video</b></summary>

The log says why. Usually the safety code is wrong (uppercase and lowercase matter), or the camera has RTSP turned off. [More about this](docs/troubleshooting.md#camera-not-showing-video).
</details>

See [Troubleshooting](docs/troubleshooting.md) for everything else.

## Contributing

Bug reports, fixes and new device support are all welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to get started. To report a vulnerability, follow [SECURITY.md](SECURITY.md).

The streaming code follows [homebridge-ezviz](https://github.com/viguza/homebridge-ezviz), so fixes can be shared between the two plugins.

If the plugin is useful to you, a ⭐ helps others find it. You can also [sponsor it on GitHub](https://github.com/sponsors/viguza) or [through PayPal](https://paypal.me/viguza).

## Disclaimer

This is an independent project, not affiliated with or endorsed by Imou, Dahua, Apple or Homebridge. Imou has no public documentation for finding its cameras on the network, so a change on their side can break the plugin.

Licensed under the [Apache License 2.0](LICENSE).
