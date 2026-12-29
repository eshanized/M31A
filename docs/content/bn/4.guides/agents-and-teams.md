---
title: এজেন্ট ও টিম
description: Specialist subagent ব্যবহার, delegation boundary কনফিগার এবং পরীক্ষামূলক multi-agent team সমন্বয় করুন।
---

M31A বিশেষায়িত agent-এর কাছে কাজ delegate করতে পারে। Subagent সীমিত কাজ করে ফলাফল caller-কে ফেরত দেয়। Experimental agent team parallel কাজের জন্য durable task coordination ও আলাদা Git worktree যোগ করে। সাধারণ delegation agent availability ও permission-এর ওপর নির্ভর করে; durable team-এর জন্য অতিরিক্ত experimental setting দরকার।

## Agent পরিচালনা

Agent support `experimental.enableAgents` দ্বারা নিয়ন্ত্রিত (default-এ চালু)। Interactive session-এ:

```text
/agents list
/agents enable <agent-name>
/agents disable <agent-name>
```

`/agents list` বর্তমান session-এর registered agent definition দেখায়। Registered name দিয়ে agent enable/disable করুন। Disabled বা unregistered name invoke করা যায় না।

### বিল্ট-ইন বিশেষজ্ঞ এজেন্ট

`AgentRegistry` (`packages/core/src/agents/registry.ts`) নিচের বিল্ট-ইন লোকাল এজেন্টগুলো রেজিস্টার করে:

| এজেন্টের নাম | ভূমিকা |
| --- | --- |
| `codebase_investigator` | সীমিত রিড-ওনলি অন্বেষণ (`list_directory`, `read_file`, `glob`, `grep_search`; সর্বোচ্চ `20` টার্ন / `5` মিনিট) যা স্ট্রাকচার্ড `SummaryOfFindings`, `ExplorationTrace`, `RelevantLocations`, `UnresolvedQuestions`, এবং `ScopeNote` রিটার্ন করে। |
| `cli_help` | M31A CLI ব্যবহার, ফ্ল্যাগ এবং কনফিগারেশন সম্পর্কে প্রশ্নের উত্তর দেয়। |
| `generalist` | নেস্টেড ডেলিগেশনসহ (`allow_subagents: true`) সাধারণ টাস্ক সম্পাদন। |
| `browser_agent` | পরীক্ষামূলক Chrome ব্রাউজার অটোমেশন (`agents.browser.enabled` চালু থাকলে); [Browser Agent গাইড](/bn/guides/browser-agent) দেখুন। |

## Delegation boundary

মূল agent `invoke_agent` ব্যবহার করে focused investigation বা implementation delegate করে। Runtime-এ `delegate_to_agent`-ও উপলভ্য।

Custom agent-এর YAML frontmatter-এ `allow_subagents: true` দিলে nested delegation চালু হয়; default-এ custom agent-এ এটি বন্ধ। Built-in `generalist` একই safety boundary-তে এটি চালু করে। Nested invocation সর্বোচ্চ দুই subagent level। Child agent-দের agent-team tool দেওয়া হয় না। তারা কেবল অনুমোদিত tool ব্যবহার করতে পারে এবং workspace boundary বহাল থাকে। উপলব্ধ থাকলে সাবএজেন্ট প্রম্পটে `ProjectProfileService`-এর ক্যাশড প্রজেক্ট প্রোফাইলও যুক্ত করা হয়।

উদাহরণ:

```yaml
---
name: test-investigator
description: Investigates a failing test
allow_subagents: true
tools:
  - list_directory
  - read_file
  - grep_search
  - invoke_agent
---
```

Delegated কাজ ছোট ও স্পষ্ট রাখুন। প্রত্যাশিত output, প্রাসঙ্গিক file এবং edit করার অনুমতি আছে কিনা উল্লেখ করুন। Integration-এর আগে change ও evidence review করুন।

## Durable team চালু করুন

Durable team পরীক্ষামূলক ও default-এ বন্ধ। `experimental.agentTeams` চালু করে M31A restart করুন:

```json
{
  "experimental": {
    "enableAgents": true,
    "agentTeams": true
  }
}
```

`agent_team` tool registered local agent, teammate, task, message, file ownership ও run সমন্বয় করে। Task dependency সম্পূর্ণ না হলে teammate সেটি claim করতে পারে না। প্রতিটি teammate আলাদা Git worktree-তে চলে; workspace অবশ্যই Git repository হতে হবে। Task-এর workspace-relative file ownership `ownedPaths` দিয়ে ঘোষণা করুন; overlapping active ownership প্রত্যাখ্যাত হয় এবং `ownedPaths` symlink বা generated directory (`node_modules`, `dist`, `build`, `coverage`, `.m31a`, `.git`) অনুসরণ না করে নিরাপদভাবে প্রসারিত হয়।

কোনো task `task_add` বা `task_claim`-এর মাধ্যমে সক্রিয় হলে, M31A Impact `dependsOn`-এ থাকা task বাদ দিয়ে সক্রিয় (`in_progress` ও `blocked`) task সীমানার বিপরীতে উভয় দিকের static dependency পরীক্ষা করে। নিশ্চিত static dependency সমান্তরাল কাজ ব্লক করে; অনিশ্চিত বিশ্লেষণকে স্বাধীনতা হিসেবে ধরে নেওয়া হয় না।

## Agent behavior graph primitives

`@m31a/core`-এ `AgentBehaviorGraph` এবং `buildAgentBehaviorGraph` স্পষ্ট কনফিগারেশন থেকে agent, tool, MCP server, skill, policy ও evaluation-এর মধ্যে deterministic সম্পর্ক মডেল করে এবং অজানা রেফারেন্স অনুমান না করে unresolved হিসেবে সংরক্ষণ করে।

## রিমোট A2A এজেন্ট প্রমাণীকরণ

রিমোট Agent-to-Agent (A2A) ডেফিনিশনগুলো রিমোট `AgentCard` সিকিউরিটি স্কিম অনুযায়ী OAuth 2.0, OpenID Connect (`.well-known/openid-configuration` ডিসকভারি এবং PKCE কলব্যাক প্রমাণীকরণসহ `OpenIdConnectAuthProvider`-এর মাধ্যমে `openIdConnect`), HTTP auth এবং `header`, `query` বা `cookie` অবস্থানে API কী সমর্থন করে।

## লাইভ এক্সিকিউশন গ্রাফ (`/teams`)

`/teams [team-name]` (এলিয়াস `/team`, ডিফল্ট `default`) চালালে
`TeamExecutionDialog` খোলে যেখানে টিমের স্টেট ও লাইভ `TeamEvent` আপডেট দেখা যায়।

| কী | কাজ |
| --- | --- |
| `↑`/`k`, `↓`/`j` | দৃশ্যমান টাস্কগুলোর মধ্যে নেভিগেট করুন। |
| `f` | টাস্ক ফিল্টার বদলান (`all`, `active`, `blocked`, `completed`)। |
| `c` | সম্পন্ন টাস্কগুলো ভাঁজ বা প্রসারিত করুন। |
| `t` | ক্রমবদ্ধ ইভেন্ট টাইমলাইন টগল করুন। |
| `g` | রিড-ওনলি ওয়ার্কট্রি `git status` ও `diff --stat` দেখুন (`.m31a/worktrees`-এর মধ্যে সীমাবদ্ধ)। |
| `m` | `agent_team`-এর মাধ্যমে মেইলবক্স মেসেজ পাঠান। |
| `x` | নির্বাচিত টাস্কের কিউড বা চলমান রান বাতিল করুন। |
| `Esc` / `Ctrl+C` | ডায়ালগ বন্ধ করুন। |

## Concurrency ও recovery

Default team concurrency দুইটি active run। একই teammate-এর run ধারাবাহিকভাবে চলে; আলাদা teammate parallel চলতে পারে। Team state mutation ও settled run-এর পর সংরক্ষিত হয় এবং explicit save/load সমর্থন করে। Restart-এর পর interrupted run recover করে queue করা যায়; এতে task সম্পন্ন হয়েছে এমন বোঝায় না।

## ভালো অভ্যাস

- Independent subsystem বা file ownership অনুযায়ী investigation ভাগ করুন।
- একটির ফল অন্যটির আগে দরকার হলে dependency দিন।
- প্রত্যেক task-এর সীমিত লক্ষ্য ও completion condition রাখুন।
- Write scope overlap এড়ান; সমর্থিত হলে `ownedPaths` দিন।
- Changed file, test result ও বাকি ঝুঁকির report চান।
- Integrated change review করে repository verification চালান।

সম্পর্কিত: [Built-in tools](/bn/guides/tools), [Git worktrees](/bn/guides/worktrees), [Sandboxing](/bn/guides/sandboxing), [Browser Agent](/bn/guides/browser-agent)।
