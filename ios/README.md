# Yosemite Flyover — iOS

Minimal SwiftUI + WKWebView shell that loads the offline WebGL flyover from a bundled static site.

## Build the web bundle

From the repo root (requires Node.js):

```bash
npm ci
npm run build:ios-web
```

This writes `ios/YosemiteFlyover/WebBundle/` (`index.html`, JS/CSS assets, and `terrain/`).

## Apply Dev “Send to app” edits

From the repo root (Node 18+, no install):

```bash
node scripts/apply-dev-edits.mjs path/to/idyllwild-edits-YYYY-MM-DD-HHMM.json
```

Writes the normalized JSON to `public/terrain/building-edits.json` and
`ios/YosemiteFlyover/WebBundle/terrain/building-edits.json` (buildings, trees,
published places). Then rebuild the iOS web bundle if you need fresh JS assets.

## Open & run in Simulator

```bash
open ios/YosemiteFlyover.xcodeproj
```

Or from the CLI:

```bash
xcodebuild \
  -project ios/YosemiteFlyover.xcodeproj \
  -scheme YosemiteFlyover \
  -destination 'platform=iOS Simulator,name=iPhone 17' \
  -configuration Debug \
  CODE_SIGNING_ALLOWED=NO \
  build
```

The app serves the bundle via `app://yosemite/...` so absolute `/terrain/...` fetches work offline.
