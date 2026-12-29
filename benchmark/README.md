# Benchmarks

The benchmark harness measures selected internal costs that are intentional but
workload-sensitive: large query normalization, retry-context rebuilding,
response-hook isolation, and retryable-body snapshots. Retryable-body scenarios
include a string control alongside copied `ArrayBuffer` and reconstructed
`FormData` inputs. The initial scenarios measure preparation of the replayable
body. The rebuild scenarios include a hook reading its inspection copy.
Header-only hooks skip that copy. Earlier reports measured an eager copy when
a hook was configured, so account for this change when comparing baselines.

The `single-upload` scenarios construct a 1 MiB binary POST through the
attempt loop using a local stub transport. They measure request construction
and a bodyless response, with no request hook, a header-only hook, or a hook
that reads its inspection copy. Without hooks, the native request captures
the data directly. Hooked requests also capture a stable payload before
caller code can reuse the buffer. These timings exclude network transfer.

Run the full local benchmark (the command builds the current source first):

```bash
npm run benchmark
```

Pass harness options after npm's `--` separator. For example,
`npm run benchmark -- --output benchmark-results/local.json` saves a report.
Use `--json` for JSON output or `--baseline <path>` to display timing ratios
in the human-readable report. A slower timing does not fail the command.
A missing or invalid baseline file does.

`npm run benchmark:smoke` runs every scenario with minimal sampling. CI and the
release workflow use this mode only to prevent the harness from becoming stale;
they do not enforce timing thresholds.

Reports include the Node.js and host environment, package version, Git commit,
dirty-worktree state, sample configuration, and raw samples. Compare performance
changes on the same machine and Node.js version whenever possible. Checked-in
results are observations, not service-level objectives or proof of performance
on other hardware.

The checked-in `v1.0.9` baseline records a clean release-candidate commit. It
remains descriptive evidence for the recorded environment, not a portable
performance target.

The harness must not motivate changes that weaken caller isolation, retry-body
replayability, independent sequential response hooks, or other documented
behavioral guarantees.
