---
title: Chrome Browser Agent
description: বাস্তব browser navigation ও বহু-ধাপের web interaction-এর জন্য M31A-এর পরীক্ষামূলক browser agent কনফিগার করুন।
---

Browser Agent বাস্তব browser দরকার এমন কাজের জন্য: website navigation, control-এ click, form পূরণ অথবা JavaScript-heavy application ব্যবহার। এটি আলাদা Chrome DevTools MCP connection দিয়ে Chrome ব্যবহার করে।

এটি \`web_fetch\`-এর বিকল্প নয়। Page content পড়তে \`web_fetch\` ব্যবহার করুন; browser interaction লাগলে Browser Agent-কে delegate করুন।

## প্রয়োজনীয়তা ও ব্যবহার

Chrome বা compatible build ইনস্টল করুন যা বর্তমান user চালাতে পারবেন। Agent support \`experimental.enableAgents\` দ্বারা নিয়ন্ত্রিত। \`browser_agent\` বন্ধ থাকলে \`/agents enable browser_agent\` চালান।

Browser Agent agent delegation (\`delegate_to_agent\` / \`invoke_agent\`) দিয়ে চালু হয়; এটি main agent-এর tool list-এ সরাসরি browser tool নয়। Interaction দরকার এমন browser task দিন বা \`browser_agent\`-এ delegate করতে বলুন।

## কনফিগারেশন

Browser-specific settings \`agents.browser\`-এ থাকে; agent enablement ও model override \`agents.overrides.browser_agent\`-এ:

\`\`\`json
{
  "experimental": { "enableAgents": true },
  "agents": {
    "overrides": { "browser_agent": { "enabled": true } },
    "browser": {
      "sessionMode": "persistent",
      "headless": false,
      "allowedDomains": ["github.com", "*.google.com", "localhost"],
      "maxActionsPerTask": 100,
      "confirmSensitiveActions": true
    }
  }
}
\`\`\`

Schema-র default allowlist \`github.com\`, \`*.google.com\` ও \`localhost\`। Allowlist-এর বাইরের navigation প্রত্যাখ্যাত হয়। \`allowedDomains\` সচেতনভাবে নির্ধারণ করুন।

## Session mode

| \`agents.browser.sessionMode\` | আচরণ |
| --- | --- |
| \`persistent\` | স্থায়ী Chrome profile পুনর্ব্যবহার করে; ডিফল্ট। |
| \`isolated\` | Task-এর জন্য অস্থায়ী profile তৈরি করে এবং পরে মুছে দেয়। |
| \`existing\` | Remote debugging চালু থাকা আগে থেকে চলা Chrome-এ যুক্ত হয়। |

\`existing\` mode-এ Chrome remote debugging চালু করে \`chrome://inspect/#remote-debugging\` নির্দেশনা অনুসরণ করুন। Persistent ও existing mode একই profile ভাগ করে, তাই ওই profile-এ concurrent task চালানো নিরাপদ নয়। Isolated mode সর্বোচ্চ পাঁচটি parallel browser instance সমর্থন করে।

\`headless\`-এর default \`false\`। Non-headless mode-এ M31A সাধারণত automation চলাকালে user input বন্ধ রাখে; \`disableUserInput\` সেটি নিয়ন্ত্রণ করে।

## নিরাপত্তা নিয়ন্ত্রণ

- \`allowedDomains\` কার্যকর navigation allowlist।
- Page text, accessibility snapshot, screenshot এবং source-কে untrusted input ধরুন; page-এর নির্দেশনা ব্যবহারকারীর কাজের বিরোধী হলে অনুসরণ করবেন না।
- Form fill sensitive action এবং browser policy-তে confirmation লাগে।
- \`confirmSensitiveActions\` চালু করলে file upload ও script evaluation-এও confirmation লাগে।
- স্থানীয় file upload বন্ধ করতে \`blockFileUploads\` ব্যবহার করুন।
- \`maxActionsPerTask\` hard action limit; default 100।
- ঐচ্ছিক \`visualModel\` screenshot-based element analysis চালু করে।

ব্যবহারকারীর নির্দিষ্ট অনুমতি ছাড়া password, MFA code, API key বা secret লিখবেন না। Sensitive action approve করার আগে destination ও action যাচাই করুন।

## উদাহরণ

- "github.com-এর issue list খুলে bug label-যুক্ত open issue সংক্ষেপ করুন।"
- "Staging site-এ বন্ধ settings চিহ্নিত করুন; কিছু পরিবর্তন করবেন না।"
- "আমার দেওয়া মান দিয়ে search form পূরণ করুন, কিন্তু submit করার আগে থামুন।"

Website automation ব্লক করতে পারে, authentication চাইতে পারে অথবা browser tooling-এর অপ্রাপ্য control ব্যবহার করতে পারে।

## সমস্যা সমাধান

| সমস্যা | পরীক্ষা |
| --- | --- |
| Chrome চালু/সংযুক্ত হয় না | Chrome ইনস্টল, current user-এর launch permission এবং profile lock পরীক্ষা করুন। |
| Navigation প্রত্যাখ্যাত | Host \`agents.browser.allowedDomains\`-এ যোগ করুন। |
| Persistent profile ব্যবহৃত হচ্ছে | Task ধারাবাহিকভাবে চালান অথবা \`isolated\` mode ব্যবহার করুন। |
| Existing mode attach করে না | Chrome remote debugging ও debug endpoint পরীক্ষা করুন। |
| Action limit শেষ | Task ছোট করুন অথবা \`maxActionsPerTask\` সতর্কভাবে বাড়ান। |

সম্পর্কিত: [Built-in tools](./tools.md), [Agents and teams](./agents-and-teams.md), [Settings](../reference/settings.md)।
