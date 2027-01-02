# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.2.3] - 2027-01-01

### Security
- Invalid network packets received during a live view are now ignored, and so are packets from any device other than the one watching
- If another device on the network claims to be one of your cameras, the plugin stays with the camera as long as it answers from its last address, instead of connecting to whichever answers first
- A malformed answer to the motion alerts can no longer keep Homebridge busy
- Debug logs no longer include live view encryption keys

## [1.2.2] - 2026-12-31

### Changed
- Each camera's motion sensor now has a name in HomeKit, such as "Garage Motion"
- The docs explain that motion detection has to be on in the Imou Life app for each lens, since some cameras only report people and vehicles to the app

## [1.2.1] - 2026-12-31

### Fixed
- The settings form in the Homebridge UI showed a saved camera as empty, and added an empty camera when saving
- Motion on the second lens of dual cameras that call it `VideoSource100` is now recognized as the second lens's

## [1.2.0] - 2026-12-30

### Added
- `enableHksv`, to record plug-in cameras with HomeKit Secure Video, with sound and the seconds before the motion. H.264 cameras are recorded as they are, others are converted. Needs a home hub and an iCloud+ plan

## [1.1.0] - 2026-12-30

### Added
- Motion alerts for plug-in cameras. Each camera gets a motion sensor in the Home app, for notifications and automations. They come straight from the camera over ONVIF, on the local network
- If a dual camera doesn't say which lens saw the motion, both lenses report it

## [1.0.1] - 2026-12-30

### Changed
- The plugin is now called "Imou" in the Homebridge UI, instead of "Imou Homebridge Plugin"
- `ffmpeg-for-homebridge` is now 2.2.3 or newer, which fixes a high-severity advisory in its `tar` dependency
- The README shows the Certified by Homebridge badge

## [1.0.0] - 2026-12-29

First release.

### Added
- Cameras are set up with their serial number, username and safety code, like in homebridge-ezviz, and found on the local network
- `deviceName` is optional: a camera without one is named after its model
- `dualCamera`, to add each lens of a camera with two lenses as its own camera, like in homebridge-ezviz
- `ip`, under Advanced, for a camera that can't be found on the network
- Live view with sound, and snapshots, over the camera's local RTSP stream
- A stream buffer that keeps plug-in cameras connected, so live view and snapshots start from a picture already in memory
- `batteryPowered`, to connect to a camera only while it's being watched
- H.265 cameras are converted to H.264 for HomeKit
- Clear messages in the log when a camera can't be found or reached, saying what to check
