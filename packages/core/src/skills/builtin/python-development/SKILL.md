---
name: python-development
description: Python application and API development with FastAPI, Django, or Flask, including typing, project layout, dependencies, and testing with pytest. Use for Python services, endpoints, scripts, or package work in Python projects.
applicability: [python, api, fastapi, django, flask]
---

# Python Development

## Scope

Python 3.10+ services and packages. Confirm the project's framework from the
profile/dependencies (FastAPI, Django, Flask) and its tooling (pyproject.toml,
Poetry/uv/pip, pytest) before adding conventions of your own.

## Core guidance

1. **Project shape.** Standard src/day layout per the existing project;
   dependencies declared in `pyproject.toml` (or the project's requirements
   workflow). Pin ranges deliberately; never edit lockfiles by hand.
2. **Typing.** Annotate public APIs and service boundaries; use the project's
   checker (mypy/pyright) configuration. Prefer dataclasses/Pydantic models
   for data crossing boundaries over loose dicts.
3. **Configuration via environment.** `pydantic-settings` (FastAPI), Django
   settings modules, or explicit env reads — secrets never committed, never
   defaulted to production values.
4. **FastAPI:** routers per resource under a versioned prefix, Pydantic
   request/response models (response_model explicit), dependencies for
   session/auth via `Depends`, async only where the data layer is async —
   do not mix blocking calls into async handlers.
5. **Django:** models/migrations discipline (see `database-design`), views
   thin with serializers/forms doing validation, settings split by
   environment, management commands for ops tasks.
6. **Flask:** application factory + blueprints, request validation at the
   boundary (schema/marshmallow/pydantic per project), error handlers
   returning the project's envelope.
7. **Errors and logging.** Domain exceptions mapped explicitly at the
   boundary; structured logging with request correlation; no bare
   `except:` swallowing.

## Testing

- pytest with fixtures mirroring production wiring (test client, DB
  transactions rolled back per test); cover validation and error paths, not
  only happy paths. Respect the project's asyncio mode rather than sprinkling
  `run_until_complete`.

## Pitfalls

- Mutable default arguments, import-time side effects, global state in
  modules used by workers.
- `pip install` ad-hoc into environments instead of declaring dependencies.
- f-string SQL, `eval`, and shelling out with unsanitized input.
- Blocking sync I/O inside async endpoints (starves the event loop).

## Verification

- Run the project's checks: `pytest`, formatter/lint (ruff/black per config),
  and type checker where configured.
- Boot the app/service and hit the changed endpoints once end to end.
