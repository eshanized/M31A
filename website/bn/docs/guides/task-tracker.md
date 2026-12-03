---
title: টাস্ক ট্র্যাকার
description: M31A-এর পরীক্ষামূলক task tracker দিয়ে epic, task, bug, parent relationship ও dependency পরিচালনা করুন।
---

M31A-তে structured work planning-এর জন্য experimental task tracker আছে। এটি task type, status, optional parent relationship ও dependency রাখে। এটি lightweight \`write_todos\` tool থেকে আলাদা এবং default-এ বন্ধ।

## চালু করুন

Settings-এ \`experimental.taskTracker\` true করুন এবং M31A restart করুন:

\`\`\`json
{
  "experimental": {
    "taskTracker": true
  }
}
\`\`\`

## Task type ও status

প্রতিটি task-এর generated ছয়-অক্ষরের hexadecimal ID, title, বিস্তারিত description, type, status ও dependency list থাকে।

| Field | মান | অর্থ |
| --- | --- | --- |
| Type | \`epic\`, \`task\`, \`bug\` | কাজের ধরন। |
| Status | \`open\` | তৈরি এবং কাজের জন্য প্রস্তুত। |
| Status | \`in_progress\` | কাজ চলছে। |
| Status | \`blocked\` | কাজ এগোতে পারছে না। |
| Status | \`closed\` | কাজ শেষ। |

\`parentId\` দিয়ে parent task এবং dependency ID যুক্ত করা যায়।

## উপলভ্য tool

| Tool | কাজ |
| --- | --- |
| \`tracker_create_task\` | title ও description দিয়ে epic/task/bug তৈরি; optional parent ও dependency ID। |
| \`tracker_update_task\` | title, description, status বা dependency update। |
| \`tracker_get_task\` | ID দিয়ে task-এর বিবরণ আনে। |
| \`tracker_list_tasks\` | status, type বা parent দিয়ে filter করে। |
| \`tracker_add_dependency\` | দুটি task-এর মধ্যে dependency যোগ করে। |
| \`tracker_visualize\` | task graph-কে ASCII tree-তে দেখায়। |

Creation-এর জন্য \`title\`, \`description\` ও \`type\` লাগে। Update-এর জন্য task \`id\` লাগে। Creation বা lookup থেকে পাওয়া সঠিক ID ব্যবহার করুন।

## প্রস্তাবিত workflow

1. একাধিক deliverable থাকলে epic তৈরি করুন।
2. আলাদা করে যাচাই করা যায় এমন অংশের child task তৈরি করুন।
3. আগে একটি কাজ শেষ হওয়া দরকার হলে dependency দিন।
4. status ও parent relationship দেখতে task list করুন।
5. কাজের সঙ্গে status open, in-progress, blocked ও closed করুন।
6. graph visualize করে dependency structure দেখুন।

উদাহরণ agent request:

\`\`\`text
Create an epic for release preparation.
Add tasks for changelog review, package verification, and documentation review.
Make package verification depend on changelog review.
List the open tasks and visualize the task graph.
\`\`\`

এটি agent-কে দেওয়া natural-language নির্দেশ, tracker tool চালানোর CLI syntax নয়।

Progress checklist-এর জন্য \`write_todos\` ব্যবহার করুন। Typed record, persistent ID, parent/child, dependency, filter বা graph দরকার হলে task tracker ব্যবহার করুন। এটি experimental; Git history বা issue tracking-এর বিকল্প নয়।

সম্পর্কিত: [Built-in tools](./tools.md), [Agents and teams](./agents-and-teams.md), [Settings](../reference/settings.md)।
