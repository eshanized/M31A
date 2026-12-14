---
name: database-design
description: Database schema design, SQL, migrations, and data-access patterns for PostgreSQL, MySQL, MongoDB, and SQLite via Prisma, SQLAlchemy, Django ORM, or raw SQL. Use for schema changes, queries, indexes, migrations, or data-layer refactors.
applicability: [database, postgresql, mysql, mongodb, sqlite, prisma, sqlalchemy]
---

# Database Design and Data Access

## Scope

Relational-first guidance (PostgreSQL/MySQL/SQLite) with MongoDB notes where
the project evidences it. Confirm the data layer from the profile
(Prisma, SQLAlchemy, Django ORM, Mongoose, pg) and follow its migration
workflow exactly.

## Schema design

1. **Model the domain invariants.** Primary keys, foreign keys with explicit
   delete behavior (`ON DELETE CASCADE` only when ownership is real),
   `NOT NULL` + `CHECK` constraints for invariants the app also enforces.
   Constraints are the last line of defense; application checks alone race.
2. **Naming and types.** snake_case tables/columns (Postgres convention),
   `timestamptz` for times, numeric types for money (never float),
   `text`/`varchar` deliberately, booleans not 0/1 flags.
3. **Indexes from queries.** Index what WHERE/JOIN/ORDER BY actually use;
   add indexes for foreign keys; avoid speculative indexes that tax writes.
   Justify each index in the migration description.
4. **MongoDB documents** when the project uses it: embed what is read
   together (bounded arrays), reference what is shared; validate with
   schemas in the data layer, not only in handlers.

## Migrations

1. Every schema change is a reversible migration (up + down) generated/committed
   through the project's tool (Prisma Migrate, Alembic, Django migrations).
   Never hand-edit applied migrations or the schema file without generating.
2. **Expand–migrate–contract** for live data: add nullable/backfill, deploy
   code tolerating both shapes, then drop old columns in a later migration.
   Destructive changes never ship in the same step as dependent code.
3. Backfills are batched and resumable for large tables; document expected
   lock time for index/constraint changes on big tables.

## Data access

1. **Parameterized queries always.** No string-built SQL with user input, in
   any layer, ever. ORM/file APIs still interpolate ids in raw fragments —
   audit those.
2. **Transactions at use-case boundaries.** Multi-write operations atomic;
   isolation levels chosen deliberately (document `SERIALIZABLE` needs).
   Keep transactions short; no network calls inside.
3. **N+1 discipline.** Eager-load/join/batch (`selectinload`, `include`,
   DataLoader per stack) and verify with query logging on list endpoints.
4. **Pagination and ordering** are part of the contract: stable sort keys,
   bounded page sizes.
5. **Connections** come from the project's pool/session management; sessions
   scoped per request/task and closed deterministically — no global shared
   session objects.

## Pitfalls

- `SELECT *` into API responses; missing tenant/workspace filters on queries.
- Migrations that only work on empty databases.
- Storing secrets/tokens plaintext; JSONB blobs for columns needing constraints.
- Float money, local-naive timestamps, and `VARCHAR(255)` for unbounded text.

## Verification

- Apply migrations up and down on a scratch database; run the data-layer tests.
- Explain the query plan for new/changed hot queries (`EXPLAIN ANALYZE`
  where the project supports it).
