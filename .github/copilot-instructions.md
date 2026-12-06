# Copilot Instructions

- Treat this as a simulation only; never describe it as certified or safe for real machinery.
- Keep HTTP, domain, persistence, runtime, controller, and frontend responsibilities separated.
- Put signal-phase and scheduling decisions in the backend domain; the frontend must not infer or command physical signal states.
- Preserve per-junction input serialization, transactional state/audit/event persistence, optimistic version checks, and controller command correlation.
- Any safety behavior change must include focused domain or API regression tests.
- Run `npm test` and `npm run build` after behavior changes.
