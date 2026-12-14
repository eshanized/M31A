---
name: backend-api
description: Design and implement backend services and HTTP APIs with Express, Fastify, NestJS, Hono, or framework-native handlers, covering routing, validation, errors, auth, and middleware. Use for API endpoints, server routes, middleware, and backend service structure.
applicability: [api, backend, express, fastify, nestjs, hono]
---

# Backend and API Development

## Scope

Server-side HTTP APIs in Node/TypeScript (framework-specific modules where
present) and the framework-neutral discipline below. For Next.js route
handlers also follow the `nextjs` skill; for Python use
`python-development`.

## Core guidance

1. **Contract first.** Define each endpoint's method, path, request/response
   schemas, status codes, and error shape before implementation. Keep one
   error envelope convention across the API; never leak stack traces or
   internal messages to clients.
2. **Validate at the boundary.** Parse and validate every input (params,
   query, body, headers) with the project's schema tool (Zod/Joi/class-validator
   per stack). Unvalidated input never reaches business logic or the database.
3. **Routing and layering.** Thin HTTP handlers that parse, call a service,
   and format the response. Business logic lives in services, persistence in
   repositories/data layer — handlers contain neither SQL nor core rules.
4. **Middleware with intent.** Auth, logging, request-id, rate limiting, and
   error handling as explicit middleware in a documented order. Each must be
   able to short-circuit safely; no hidden global state between requests.
5. **Authn/authz.** Authenticate identity, then authorize per-resource.
   Deny by default; check ownership on every object access (IDOR is the
   default bug, not the exception). Secrets only from environment/config.
6. **Errors and observability.** Map domain errors to HTTP statuses in one
   place. Structured logs with request ids; health/readiness endpoints that
   reflect real dependencies.
7. **Data access.** Parameterized queries only; transactions for multi-write
   operations; pagination on every list endpoint (cursor preferred for
   feeds, offset tied to max limits).

## Framework notes

- **Express:** routers per resource, async error forwarding to the central
  error handler, no business logic in route callbacks.
- **Fastify:** schema-first routes (`schema` on route options) so validation
  and serialization are framework-enforced; plugins for cross-cutting concerns.
- **NestJS:** controllers thin, providers/services own logic, guards for
  auth, pipes for validation, exception filters for the error envelope.
- **Hono:** keep handlers composable middleware-style; use the validator
  helpers so types flow from schema to handler.

## Pitfalls

- Returning database rows verbatim as API responses (field leakage).
- `500` with raw exception text, and 200-for-everything APIs.
- Auth checks done only in the UI; trusting client-supplied ids/roles.
- N+1 queries hidden inside serializers.

## Verification

- Exercise each endpoint's success, validation-failure, unauthenticated,
  and not-found paths (curl or the project's API tests).
- Run the project's typecheck/lint/test suites for the server package.
