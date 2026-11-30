## Summary

Describe the change and why it exists.

## Validation

- [ ] `npm run lint`
- [ ] `npm test`
- [ ] `npm run test:browser-real` when browser or web-platform behavior changes
- [ ] `npm run test:types-compat` when public types change
- [ ] `npm run build`
- [ ] `npm run check:lockfile`
- [ ] `npm run check:package-metadata`
- [ ] `npm run check:pack-smoke`
- [ ] For release changes, retain the candidate with `npm run check:pack-smoke -- --retain`, then run `npm run check:publish-dry-run -- <tarball>` with the reported path
- [ ] `npm run check:dependency-audit` performed when dependencies or lockfiles change
- [ ] `npm run check:dependency-signatures` performed when dependencies or lockfiles change

## Notes

- linked issue:
- docs updated:
- behavior change:
