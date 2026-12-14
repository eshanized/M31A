---
name: devops-delivery
description: DevOps and delivery work with Docker, GitHub Actions CI/CD, and deployment configuration, covering reproducible builds, container images, pipeline correctness, and safe rollouts. Use for Dockerfile, compose, CI workflow, or deployment changes.
applicability: [devops, docker, github-actions]
---

# DevOps and Delivery

## Scope

Containers, CI pipelines, and deployment config. Follow the project's
existing platform choices (Dockerfile/compose, GitHub Actions, release
tooling); do not introduce a second pipeline or orchestrator alongside.

## Docker

1. **Multi-stage, minimal runtime.** Build in a builder stage, ship only
   runtime artifacts in the final stage; pin base images by tag (digest for
   production-critical images) and run as a non-root user.
2. **Layer caching order.** Copy dependency manifests and install before
   copying source, so code changes don't bust the dependency layer.
   Respect `.dockerignore`.
3. **Configuration via environment.** The image contains no secrets and no
   environment-specific config; 12-factor env injection at runtime.
   Healthchecks reflect real readiness.
4. **Compose for local dev parity.** Service names, ports, and env defaults
   mirror production topology; named volumes only for state that must persist.

## CI/CD (GitHub Actions and equivalents)

1. **Pipelines mirror the documented local checks.** The workflow runs the
   same lint/typecheck/test/build commands a contributor runs; a green local
   run that CI cannot reproduce is a pipeline bug.
2. **Pin actions** to major version tags (or SHAs per project policy), grant
   least-privilege `permissions:`, and never interpolate untrusted input
   (issue titles, PR names, branch names) into `run:` scripts — pass via env.
3. **Caching with keys tied to lockfiles**; cache only dependency/build
   artifacts proven reproducible. Matrix only where divergence is real.
4. **Release integrity:** build once, promote the artifact (image digest /
   bundle) through environments; smoke-test the exact artifact being shipped.
   Signing/attestation where the project has it stays in the pipeline path.

## Deployment safety

1. Rollbacks are one step: previous artifact redeployable without rebuild.
   Database migrations follow expand–contract (see `database-design`) so
   code rollback remains possible.
2. Feature flags / gradual rollout for risky changes; dashboards and alerts
   checked after rollout, not assumed.
3. Infrastructure as code changes get plan/diff review before apply; no
   console-only changes that drift from the repo state.

## Pitfalls

- `latest` tags in production paths; root containers; secrets baked in layers.
- CI that passes on untrusted PR code with write permissions/secrets.
- Deploy scripts that mutate servers in place with no rollback trail.
- `.env` files committed for convenience.

## Verification

- Build the image locally and run its healthcheck/smoke path.
- Trigger the workflow on a branch and confirm every job/step passes with
  the same commands documented for local development.
