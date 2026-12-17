# Contributing

Contributions are welcome. Please keep runtime dependencies at zero and ensure all checks pass before opening a pull request.

## Prerequisites

- Node.js `>=20.0.0`

## Workflow

```bash
npm ci
npm run typecheck
npm test
npm run build
```

## Guidelines

- Write focused tests under `tests/` for new behavior and bug fixes.
- Keep public API types exported from `src/index.ts`.
- Ensure `npm run typecheck`, `npm test`, and `npm run build` succeed cleanly.
