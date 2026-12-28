## Summary

Describe the change and why it exists.

## Validation

Which caller or release failure would these checks catch? Include the runtime,
results and any unverified cases. See the [testing strategy](https://github.com/bmurdock/clearfetch/blob/main/CONTRIBUTING.md#testing-strategy).

- [ ] `npm run lint`
- [ ] `npm test`
- [ ] `npm run test:node-integration` for native HTTP, redirect, upload or cancellation changes
- [ ] `npm run test:browser-real` when browser or web-platform behavior changes
- [ ] `npm run test:types-compat` when public types change
- [ ] `npm run build`
- [ ] `npm run check:lockfile`
- [ ] `npm run check:package-metadata`
- [ ] `npm run check:pack-smoke`
- [ ] For release changes, preview [consumer notes and migration links](https://github.com/bmurdock/clearfetch/blob/main/RELEASE.md#compatibility-and-release-notes), retain the candidate with `npm run check:pack-smoke -- --retain`, then run `npm run check:publish-dry-run -- <tarball>` with the reported path
- [ ] `npm run check:dependency-audit` performed when dependencies or lockfiles change
- [ ] `npm run check:dependency-signatures` performed when dependencies or lockfiles change

## Notes

- linked issue:
- docs updated:
- behavior change:
