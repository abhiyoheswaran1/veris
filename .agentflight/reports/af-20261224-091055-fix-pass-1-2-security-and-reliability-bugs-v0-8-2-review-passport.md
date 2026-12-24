# AgentFlight Review Passport

Readiness: Ready for review
Next action: Share the Review Passport and handoff packet for scoped review.

## Summary

- Task: Fix Pass 1+2 security and reliability bugs (v0.8.2)
- Session: af-20261224-091055-fix-pass-1-2-security-and-reliability-bugs-v0-8-2
- Changed files: 60
- Risk: high
- Verification: 5 passed, 0 failed
- Proof gaps: 0

## Verification

- passed: npm run typecheck (exit 0)
- passed: npm run lint (exit 0)
- passed: npm test (exit 0)
- passed: npm run build (exit 0)
- passed: npm --workspace=mcp run build (exit 0)

## Review Focus

- src/config/detect.ts: configuration or CI path; proof current
- mcp/package.json: dependency metadata changed; proof current
- package-lock.json: dependency metadata changed; proof current
- package.json: dependency metadata changed; proof current
- .gitignore: unknown file; proof current
- .projscanrc.json: unknown file; proof current
- mcp/server.json: unknown file; proof current
- mcp/src/tools.ts: unknown file; proof current

## Proof Gaps

- none

## Baseframe
- Task: veris-marathon-01
- Readiness: ready_for_review
- Result: .baseframe/evidence/veris-marathon-01/agentflight-result.json
- Gates: passed npm run typecheck, passed npm run lint, passed npm test, passed npm run build, passed npm --workspace=mcp run build, skipped projscan doctor --format json, skipped projscan bug-hunt --format json, skipped projscan preflight --mode before_commit --format json, skipped projscan file src/evidence/verify-evidence.ts --format json, skipped projscan file src/cli/index.ts --format json, skipped projscan simulate --plan "Reduce the risk behind Hotspot src/cli/index.ts" --format json, skipped projscan quality-scorecard --format json, skipped projscan file src/policy/policy.ts --format json, skipped projscan simulate --plan "Reduce the risk behind Hotspot src/policy/policy.ts" --format json, skipped projscan assess --mode fix-first --format json
## Artifacts

- passport-json: .agentflight/reports/af-20261224-091055-fix-pass-1-2-security-and-reliability-bugs-v0-8-2-review-passport.json
- passport-markdown: .agentflight/reports/af-20261224-091055-fix-pass-1-2-security-and-reliability-bugs-v0-8-2-review-passport.md
- handoff: .agentflight/reports/af-20261224-091055-fix-pass-1-2-security-and-reliability-bugs-v0-8-2-handoff.md
- report: .agentflight/reports/af-20261224-091055-fix-pass-1-2-security-and-reliability-bugs-v0-8-2-proof.md
- replay: .agentflight/reports/af-20261224-091055-fix-pass-1-2-security-and-reliability-bugs-v0-8-2-replay.html
- resume: .agentflight/reports/af-20261224-091055-fix-pass-1-2-security-and-reliability-bugs-v0-8-2-resume.md
- baseframe-result: .baseframe/evidence/veris-marathon-01/agentflight-result.json

## Integrity

- Hash algorithm: sha256
- Fingerprint: 4ca92d7e2c7fd5b2ab182e250bc5fc7e773e9f444c056b5469aa848a1035281d

Local only: no upload, no telemetry, no automatic PR comment.
