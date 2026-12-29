# Changelog

## [0.1.0] - Unreleased

### Added

- Cameras are set up with their serial number, username and safety code, like in homebridge-ezviz, and found on the local network
- `deviceName` is optional: a camera without one is named after its model
- `ip`, under Advanced, for a camera that can't be found on the network
- Live view with sound, and snapshots, over the camera's local RTSP stream
- A stream buffer that keeps plug-in cameras connected, so live view and snapshots start from a picture already in memory
- `batteryPowered`, to connect to a camera only while it's being watched
- H.265 cameras are converted to H.264 for HomeKit
