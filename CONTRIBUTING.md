# Contributing

Thanks for helping improve homebridge-imou. Bug reports, fixes and new camera support are all welcome.

## Reporting bugs and requesting features

Open an issue using one of the [issue templates](https://github.com/viguza/homebridge-imou/issues/new/choose). For bugs, include:

- Plugin, Homebridge and Node.js versions
- The camera model(s) involved
- Your config with the `code` removed
- The relevant log lines, ideally with Homebridge debug mode on

The plugin masks camera credentials in RTSP URLs, but review logs before posting them anyway.

**Security issues:** don't open a public issue. Follow [SECURITY.md](SECURITY.md) instead.

## Development setup

Requirements: Node.js 22, 24 or 26, and an Imou camera on the same network if you want to test against real hardware.

```bash
git clone https://github.com/viguza/homebridge-imou.git
cd homebridge-imou
npm install
npm run build
```

Useful scripts:

| Command | What it does |
|---------|--------------|
| `npm run build` | Compiles TypeScript from `src/` to `dist/` |
| `npm run lint` | Runs ESLint; warnings fail the check |
| `npm test` | Runs the Jest test suite |
| `npm run watch` | Builds, links the plugin, and restarts a local Homebridge on every change in `src/` |

`npm run watch` runs Homebridge with the config in `test/hbConfig/`, which is gitignored. Add your camera to `cameras` in `test/hbConfig/config.json` to use it. Never commit your safety code.

## Making changes

1. Fork the repository and create a branch from `main`.
2. Keep each change focused on one thing. Separate unrelated fixes into separate commits or pull requests.
3. Add or update tests for behavior you change. Bug fixes should come with a test that fails without the fix.
4. Make sure `npm run lint`, `npm run build` and `npm test` all pass.
5. Add a line under `[Unreleased]` in [CHANGELOG.md](CHANGELOG.md) describing the change from a user's point of view.
6. Open a pull request and fill in the template.

### Commit messages

Commits follow [Conventional Commits](https://www.conventionalcommits.org/) prefixes, for example:

```
fix: look for the camera again when its address changes
feat: add support for <camera>
refactor: share the stream buffer with homebridge-ezviz
```

Explain *why* in the body when it isn't obvious from the subject.

### Code guidelines

- TypeScript, formatted to pass the project's ESLint config.
- Never log secrets. Anything that can contain an RTSP URL (ffmpeg commands, ffmpeg output, error objects) must go through `redactCredentials()` from `src/utils/sanitize.ts`.
- The plugin works only on the local network, with no Imou account or cloud. Keep it that way: cameras are found by serial number (`src/utils/discovery.ts`) and reached over RTSP.
- The streaming code (`ffmpeg.ts`, `streaming-delegate.ts`, `hksv-prebuffer.ts` and the files they use) follows [homebridge-ezviz](https://github.com/viguza/homebridge-ezviz). Keep it close to that plugin, so fixes can be shared between the two.
- Keep HomeKit-blocking reads fast: don't add network retries to requests that HomeKit is waiting on.

## Code of conduct

This project follows the [Code of Conduct](CODE_OF_CONDUCT.md). By participating, you agree to uphold it.
