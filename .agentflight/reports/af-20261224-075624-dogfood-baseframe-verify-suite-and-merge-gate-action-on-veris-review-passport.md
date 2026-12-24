# AgentFlight Review Passport

Readiness: Ready for review
Next action: Share the Review Passport and handoff packet for scoped review.

## Summary

- Task: Dogfood Baseframe Verify suite and merge-gate Action on veris
- Session: af-20261224-075624-dogfood-baseframe-verify-suite-and-merge-gate-action-on-veris
- Changed files: 5
- Risk: high
- Verification: 4 passed, 0 failed
- Proof gaps: 0

## Verification

- passed: npm run typecheck (exit 0)
- passed: npm run lint (exit 0)
- passed: npm test (exit 0)
- passed: npm run build (exit 0)

## Review Focus

- .github/workflows/baseframe-gate.yml: configuration or CI path; proof current
- .baseframe/config.json: unknown file; proof current
- biome.json: unknown file; proof current
- .agentflight/config.json: AgentFlight project config
- AGENTS.md: docs file

## Proof Gaps

- none

## Baseframe
- Task: veris-dogfood-baseframe-01
- Readiness: ready_for_review
- Result: .baseframe/evidence/veris-dogfood-baseframe-01/agentflight-result.json
- Gates: passed npm run typecheck, passed npm run lint, passed npm test, passed npm run build, skipped projscan doctor --format json, skipped projscan bug-hunt --format json, skipped projscan assess --mode fix-first --format json, skipped projscan preflight --mode before_commit --format json, skipped projscan quality-scorecard --format json
## Artifacts

- passport-json: .agentflight/reports/af-20261224-075624-dogfood-baseframe-verify-suite-and-merge-gate-action-on-veris-review-passport.json
- passport-markdown: .agentflight/reports/af-20261224-075624-dogfood-baseframe-verify-suite-and-merge-gate-action-on-veris-review-passport.md
- handoff: .agentflight/reports/af-20261224-075624-dogfood-baseframe-verify-suite-and-merge-gate-action-on-veris-handoff.md
- report: .agentflight/reports/af-20261224-075624-dogfood-baseframe-verify-suite-and-merge-gate-action-on-veris-proof.md
- replay: .agentflight/reports/af-20261224-075624-dogfood-baseframe-verify-suite-and-merge-gate-action-on-veris-replay.html
- resume: .agentflight/reports/af-20261224-075624-dogfood-baseframe-verify-suite-and-merge-gate-action-on-veris-resume.md
- baseframe-result: .baseframe/evidence/veris-dogfood-baseframe-01/agentflight-result.json

## Integrity

- Hash algorithm: sha256
- Fingerprint: d8cf329d43f3d92d7340a88503ef433c7248448cd26d0b9002ebd9968711f10a

Local only: no upload, no telemetry, no automatic PR comment.
