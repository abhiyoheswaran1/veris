# AgentFlight Review Passport

Readiness: Ready for review
Next action: Share the Review Passport and handoff packet for scoped review.

## Summary

- Task: 18-pass hardening and bug fixes (v0.8.3)
- Session: af-20261225-202705-18-pass-hardening-and-bug-fixes-v0-8-3
- Changed files: 86
- Risk: high
- Verification: 4 passed, 0 failed
- Proof gaps: 0

## Verification

- passed: npm run typecheck (exit 0)
- passed: npm run lint (exit 0)
- passed: npm test (exit 0)
- passed: npm run build (exit 0)

## Review Focus

- src/config/detect-go.ts: configuration or CI path; proof current
- src/config/detect-python.ts: configuration or CI path; proof current
- src/config/detect.ts: configuration or CI path; proof current
- src/config/load.ts: configuration or CI path; proof current
- src/runners/vitest.ts: configuration or CI path; proof current
- package-lock.json: dependency metadata changed; proof current
- package.json: dependency metadata changed; proof current
- src/cli/commands/watch.ts: source code; proof current

## Proof Gaps

- none

## Baseframe
- Task: veris-100pass-01
- Readiness: ready_for_review
- Result: .baseframe/evidence/veris-100pass-01/agentflight-result.json
- Gates: passed npm run typecheck, passed npm run lint, passed npm test, passed npm run build, skipped projscan doctor --format json, skipped projscan bug-hunt --format json, skipped projscan file src/evidence/verify-evidence.ts --format json, skipped projscan file src/cli/index.ts --format json, skipped projscan simulate --plan "Reduce the risk behind Hotspot src/cli/index.ts" --format json, skipped projscan quality-scorecard --format json, skipped projscan simulate --plan "Reduce the risk behind Hotspot src/evidence/verify-evidence.ts" --format json, skipped projscan file src/policy/policy.ts --format json, skipped projscan simulate --plan "Reduce the risk behind Hotspot src/policy/policy.ts" --format json, skipped projscan assess --mode fix-first --format json, skipped projscan preflight --mode before_commit --format json
## Artifacts

- passport-json: .agentflight/reports/af-20261225-202705-18-pass-hardening-and-bug-fixes-v0-8-3-review-passport.json
- passport-markdown: .agentflight/reports/af-20261225-202705-18-pass-hardening-and-bug-fixes-v0-8-3-review-passport.md
- handoff: .agentflight/reports/af-20261225-202705-18-pass-hardening-and-bug-fixes-v0-8-3-handoff.md
- report: .agentflight/reports/af-20261225-202705-18-pass-hardening-and-bug-fixes-v0-8-3-proof.md
- replay: .agentflight/reports/af-20261225-202705-18-pass-hardening-and-bug-fixes-v0-8-3-replay.html
- resume: .agentflight/reports/af-20261225-202705-18-pass-hardening-and-bug-fixes-v0-8-3-resume.md
- baseframe-result: .baseframe/evidence/veris-100pass-01/agentflight-result.json

## Integrity

- Hash algorithm: sha256
- Fingerprint: 0c1978d6012898f5ca0aad0353b4eff6a1557d8733131ab1f3962e4781fbff8c

Local only: no upload, no telemetry, no automatic PR comment.
