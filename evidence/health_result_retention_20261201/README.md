# Health expiration UI — 1 December 2026

`frontend-test.log`: types, build,122testsPASS. No production activation.
`browser-proof.json`: real localHTTPS/ASGI/proxy response410, not a fabricated
expiry body. Synthetic code only; no external email/provider/customer execution.
`expired-result.png` was opened by principal: fixed EN message, no stale score,
share or download. No automatic retry or extra grant/scan. Two retries policy is
unchanged. FR andEN localized; ten otherlocales use explicit ENfallback.

Reproduce with existing globalPython+Playwright and separate qualified backend
Python: `python tests/health-lifecycle-browser.py --backend <backend> --python
<qualified-python> --output <new-private-directory> --expired-result`.
This is not an OS/network sandbox or production/native parity certificate.

Clockfixture deliberately observes deadline then restores clock. Public session
renewal is NOT claimed; expired cookies stay rejected. No physical purge.
Browser private logs/DBs omitted; source masked. Existing unavailable helper kept.
