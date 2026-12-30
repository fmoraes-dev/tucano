# fmoraes-dev/tucano: the patched image

This branch (`fork-ci`, the fork's default branch) only builds the image. The code is elsewhere:

- `main` mirrors `eduwxyz/tucano` main. Never commit to it.
- `feat/*`, `fix/*`: one change each, on upstream main, PR-able upstream.
- `release/<tag>-fmoraes`: generated: the official tag, the topics, one CI commit. Rebuilt, never edited.

`.github/workflows/image.yml` runs every 3 hours, on demand (Actions › Fork image › Run workflow) and when
`topics` changes. It builds when the newest official release or a listed topic branch changed since
the last `v<X.Y.Z>-fmoraes.<N>` tag, gates on `npm run typecheck` and the full `vitest run`, and only
then publishes `ghcr.io/fmoraes-dev/tucano:<X.Y.Z>-fmoraes.<N>` (amd64). N starts at 1 for each
official release and rises when the topics change. A topic that no longer applies, or a red gate,
fails the run and publishes nothing; the previous image stays the newest.

To carry a change: push its branch, add it to `topics`. To retire one (merged upstream): remove it.
