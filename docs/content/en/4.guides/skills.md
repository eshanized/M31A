---
title: Agent skills
description: Package reusable instructions and workflows as discoverable agent skills.
---

Agent Skills are directories containing a `SKILL.md` file with YAML front
matter. M31A discovers them, presents their names and descriptions to the
model, and loads the full instructions on demand through the `activate_skill`
tool.

## Skill file format

```markdown
---
name: code-review
description: Review a diff for correctness, security, and style, then summarize findings.
---

# Code review

1. Inspect the diff with read-only tools.
2. Check error handling and boundary conditions.
3. Report findings ordered by severity.
```

`skillLoader.ts` parses `name` and `description` from the front matter.
`skillManager.ts` handles discovery, enablement, and administrative gating.

## Discovery precedence

Skills are discovered from two sources, in order:

1. **User** — skills in your per-user M31A directory,
2. **Workspace** — skills in the current project.

Later scopes can override earlier ones by name.

## CLI management

```bash
m31a skills list [--all]
m31a skills enable <name>
m31a skills disable <name> [--scope]
m31a skills install <source> [--scope] [--path]
m31a skills link <path>
m31a skills uninstall <name> [--scope]
```

In the TUI, use `/skills list|link|disable|enable|reload`. The command is gated
by the skills feature setting.

## Settings

```json
{
  "skills": {"enabled": true, "disabled": []},
  "admin": {"skills": {}}
}
```

`skills.enabled` is `true` by default. `skills.disabled` lists skill names that
should not load. Admin settings can restrict which skills are permitted.

## Built-in skills

The core package ships built-in skills under
`packages/core/src/skills/builtin/`, including `skill-creator`, a curated
first-party web-development pack (`frontend-design`, `nextjs`, `vue-nuxt`,
`web-accessibility`, `browser-testing`, and more), and broader packs for
backend/API (`backend-api`), Python (`python-development`), databases
(`database-design`), DevOps (`devops-delivery`), mobile
(`mobile-development`), documentation (`documentation-writing`), and testing
(`testing-quality`). Example skills are also bundled under
`bundle/examples/skills/`.

`m31a skills list` and `/skills list` show built-in skills by default, grouped
separately from user/workspace skills. Tagged skills that match the detected
project profile are annotated with `[Matches project]`. M31A also builds a lightweight project
profile from your repository manifests and uses it — together with your
current task — to decide which tagged skills to advertise to the model.
Skills can opt into this matching with an optional `applicability` tag list
in their frontmatter; untagged skills are always advertised. Loading a skill
still happens on demand via `activate_skill`, and user/workspace skills keep
precedence over built-ins with the same name.

## Best practices

- Keep the `description` precise — it is what the model uses to decide when to
  activate the skill.
- Put the full procedure in the Markdown body, not in front matter.
- Treat skill content as trusted project code; review it before enabling.

## Next steps
