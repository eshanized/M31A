---
title: Task tracker
description: Track structured epics, tasks, bugs, parent relationships, and dependencies with M31A's experimental task tracker.
---

M31A includes an experimental task tracker for structured work planning. It stores tasks with types, statuses, optional parent relationships, and dependencies. The tracker is separate from the lightweight \`write_todos\` tool and is disabled by default.

## Enable the tracker

Set \`experimental.taskTracker\` to \`true\` in settings and restart M31A:

\`\`\`json
{
  "experimental": {
    "taskTracker": true
  }
}
\`\`\`

## Task types and statuses

Each task has a generated six-character hexadecimal ID, title, detailed description, type, status, and dependency list.

| Field | Values | Meaning |
| --- | --- | --- |
| Type | \`epic\`, \`task\`, \`bug\` | Classifies the work. |
| Status | \`open\` | Created and ready to be worked on. |
| Status | \`in_progress\` | Work is underway. |
| Status | \`blocked\` | Work cannot proceed yet. |
| Status | \`closed\` | Work is complete. |

A task may also have a \`parentId\` and a list of dependency IDs.

## Available tools

| Tool | Purpose |
| --- | --- |
| \`tracker_create_task\` | Create an epic, task, or bug with a title and detailed description; optional parent and dependency IDs. |
| \`tracker_update_task\` | Update a task's title, description, status, or dependencies. |
| \`tracker_get_task\` | Retrieve a task by ID. |
| \`tracker_list_tasks\` | List tasks, optionally filtered by status, type, or parent. |
| \`tracker_add_dependency\` | Add a dependency between two tasks. |
| \`tracker_visualize\` | Render the task graph as an ASCII tree. |

Creation requires \`title\`, \`description\`, and \`type\`. Updates require the task \`id\`. Use the exact generated ID returned by creation or lookup.

## Suggested workflow

1. Create an epic for an outcome with several deliverables.
2. Create child tasks for independently verifiable pieces.
3. Add dependencies when one task must finish before another can start.
4. List tasks to review status and parent relationships.
5. Update status as work moves through open, in-progress, blocked, and closed.
6. Visualize the graph to inspect parent and dependency structure.

Example request:

\`\`\`text
Create an epic for release preparation.
Add tasks for changelog review, package verification, and documentation review.
Make package verification depend on changelog review.
List the open tasks and visualize the task graph.
\`\`\`

This is a natural-language instruction for the agent, not CLI syntax for invoking tracker tools directly.

Use \`write_todos\` for a compact checklist that communicates progress during a turn. Use the tracker when work needs typed records, persistent IDs, parent/child relationships, dependency edges, filtering, or a graph view. The tracker is experimental and is not a replacement for Git history, issue tracking, or external project-management backups.

Related: [Built-in tools](./tools.md), [Agents and teams](./agents-and-teams.md), [Settings](../reference/settings.md).
