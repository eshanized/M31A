---
title: Task tracker
description: M31A के experimental task tracker से epics, tasks, bugs, parent relationships और dependencies प्रबंधित करें।
---

M31A में structured work planning के लिए experimental task tracker है। यह task type, status, वैकल्पिक parent relationship और dependencies रखता है। यह lightweight \`write_todos\` tool से अलग है और default रूप से बंद है।

## सक्षम करें

Settings में \`experimental.taskTracker\` को true करें और M31A restart करें:

\`\`\`json
{
  "experimental": {
    "taskTracker": true
  }
}
\`\`\`

## Task types और statuses

हर task का generated छह-character hexadecimal ID, title, detailed description, type, status और dependency list होती है।

| Field | Values | अर्थ |
| --- | --- | --- |
| Type | \`epic\`, \`task\`, \`bug\` | काम का प्रकार। |
| Status | \`open\` | बनाया गया और काम के लिए तैयार। |
| Status | \`in_progress\` | काम चल रहा है। |
| Status | \`blocked\` | काम आगे नहीं बढ़ सकता। |
| Status | \`closed\` | काम पूरा है। |

\`parentId\` से parent task और dependency IDs जोड़ी जा सकती हैं।

## उपलब्ध tools

| Tool | उद्देश्य |
| --- | --- |
| \`tracker_create_task\` | Title/description से epic, task या bug बनाता है; optional parent और dependency IDs। |
| \`tracker_update_task\` | Title, description, status या dependencies update करता है। |
| \`tracker_get_task\` | ID से task विवरण प्राप्त करता है। |
| \`tracker_list_tasks\` | Status, type या parent से filter करता है। |
| \`tracker_add_dependency\` | दो tasks के बीच dependency जोड़ता है। |
| \`tracker_visualize\` | Task graph को ASCII tree दिखाता है। |

Creation के लिए \`title\`, \`description\` और \`type\` आवश्यक हैं। Update के लिए task \`id\` दें। Creation या lookup से मिला सटीक ID उपयोग करें।

## सुझाया गया workflow

1. कई deliverables हों तो epic बनाएं।
2. स्वतंत्र रूप से verify होने वाले हिस्सों के child tasks बनाएं।
3. पहले एक task पूरा होना आवश्यक हो तो dependency जोड़ें।
4. Status और parent relationship देखने के लिए task list करें।
5. काम के साथ status को open, in-progress, blocked और closed करें।
6. Dependency structure देखने के लिए graph visualize करें।

उदाहरण agent request:

\`\`\`text
Create an epic for release preparation.
Add tasks for changelog review, package verification, and documentation review.
Make package verification depend on changelog review.
List the open tasks and visualize the task graph.
\`\`\`

यह agent को दिया natural-language निर्देश है, tracker tool चलाने का CLI syntax नहीं।

Progress checklist के लिए \`write_todos\` उपयोग करें। Typed records, persistent IDs, parent/child, dependencies, filters या graph चाहिए तो task tracker उपयोग करें। यह experimental है और Git history या issue tracking का विकल्प नहीं है।

संबंधित: [Built-in tools](./tools.md), [Agents and teams](./agents-and-teams.md), [Settings](../reference/settings.md)।
