# Configuration

The easiest way to configure the plugin is its settings page in the Homebridge UI. Everything there can also be written by hand in `config.json`:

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

Cameras need to be listed to appear in HomeKit. The serial number and safety code are on the camera's label, and in the Imou Life app.

## General options

| Option | Type | Required | Description |
|--------|------|----------|-------------|
| `platform` | string | Yes | Must be "Imou" |
| `name` | string | No | Platform name (default: "Imou") |
| `cameras` | array | No | Array of camera configurations |
| `enableHksv` | boolean | No | Lets plug-in cameras record with HomeKit Secure Video (default: false). Requires a home hub (HomePod or Apple TV) and an iCloud+ plan |

## Camera Configuration

| Option | Type | Required | Description |
|--------|------|----------|-------------|
| `serial` | string | Yes | Camera serial number, from its label. The camera is found on your network with it |
| `username` | string | Yes | Camera username (usually "admin") |
| `code` | string | Yes | Camera safety code, from its label. Uppercase and lowercase matter |
| `deviceName` | string | No | Name in the Home app. Leave it empty to use the camera's model. You can also rename it in the Home app |
| `dualCamera` | boolean | No | Enable for cameras with two lenses (e.g. IPC-S7X). Each lens gets its own camera accessory, named "… - Camera 1" and "… - Camera 2" (default: false) |
| `ip` | string | No | Advanced. Only if the camera can't be found, for example because it's on another network. See [Camera Not Found](troubleshooting.md#camera-not-found) |
| `batteryPowered` | boolean | No | Advanced. Connects only while you're watching, so the battery isn't drained. Live view takes longer to start, and there are no motion alerts or recordings (default: false) |

Only the cameras you add are used.

## How Cameras Are Found

Imou cameras answer the search that Dahua, who makes them, uses in its own tools: a UDP broadcast on port 37810. The plugin sends it on each of Homebridge's networks and picks the camera whose serial number matches. It searches again whenever a connection fails, so a camera that gets a new address from the router is found again on its own.

The video then comes from the camera's RTSP stream, in Dahua's format:

```text
rtsp://admin:SAFETY_CODE@192.168.1.50:554/cam/realmonitor?channel=1&subtype=0
```

The second lens of a dual camera is `channel=2`.

## Motion Alerts

The plugin subscribes to the camera's own motion detection over ONVIF, on port 80 of the camera, with the same username and safety code. Nothing goes through Imou's cloud. How sensitive it is, and when it's on, is set in the Imou Life app.

Turn on motion detection itself in the camera's detection settings there, for each lens of a dual camera. The app has separate switches for human and vehicle detection, and some cameras, such as the IPC-S7X, only report those to Imou's app. What the app lists as a person or a vehicle may then not reach HomeKit.

Some dual cameras, such as the IPC-S7X, don't say which lens saw the motion. Both lenses report it then, and you can turn off the notifications of either in the Home app.

## HomeKit Secure Video

With `enableHksv` on, restart Homebridge, open the camera's settings in the Home app and choose when to record under Recording Options. Recordings start with the camera's [motion alerts](#motion-alerts), so those have to work first. If both lenses of a dual camera report the same motion, both record it. You can turn off recording for either in the Home app.

[← Back to the README](../README.md)
