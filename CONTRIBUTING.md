# Contributing to PATH-OS

1. Open an issue before a large change.
2. Sign-off commits (`Signed-off-by:`) — DCO 1.1.
3. No secrets, no `.env`, no patient data, no face images.
4. Do not add a second backend. Adapters stay behind `LivingGatePort` / `LedgerAnchor`.
5. Do not simulate CSI as present. Missing hardware must fail closed.
6. Tests: `npx vitest run tests/path-os`.
7. A PR that introduces client-minted Living Gate nonces will be rejected.
