# Idyllwild Flyover

Arcade drone flyover of Idyllwild.

## Dev edits → published app

In Dev mode, **Send to app** packs building/tree edits and saved Places into one
JSON file (share sheet on iPhone, clipboard/fallback elsewhere). Bake it in with:

```bash
node scripts/apply-dev-edits.mjs path/to/idyllwild-edits-YYYY-MM-DD-HHMM.json
```

That updates `public/terrain/building-edits.json` and the iOS WebBundle copy.
See `ios/README.md` for Simulator rebuild steps.
