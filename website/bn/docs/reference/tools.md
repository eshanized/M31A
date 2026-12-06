---
title: টুল রেফারেন্স
description: সঠিক বিল্ট-ইন টুল নাম, তাদের উদ্দেশ্য, সীমাবদ্ধতা, এবং প্ল্যান মোড উপলব্ধতা।
---

নিচের টুল নামগুলো `packages/core/src/tools/definitions/base-declarations.ts` এবং `packages/core/src/tools/tool-names.ts`- থেকে আসে। পলিসি রুল, `tools.allowed`, `tools.confirmationRequired`, এবং `tools.exclude`-এ এই সঠিক নামগুলো ব্যবহার করুন।

## ফাইলসিস্টেম এবং সার্চ

| নাম | উদ্দেশ্য | প্ল্যান মোড |
| --- | --- | --- |
| `list_directory` | ডিরেক্টরির এন্ট্রি লিস্ট করুন। | হ্যাঁ |
| `glob` | ফাইলকে গ্লোব প্যাটার্নের সাথে মিলান করুন। | হ্যাঁ |
| `grep_search` | ripgrep বা ফলব্যাক ম্যাচার দিয়ে ফাইল কনটেন্ট সার্চ করুন। | হ্যাঁ |
| `read_file` | একটি ফাইল পড়ুন, অপশনালি লাইন রেঞ্জ দিয়ে। | হ্যাঁ |
| `read_many_files` | এক কলেই একাধিক ফাইল পড়ুন। | না |

## এডিটিং

| নাম | উদ্দেশ্য | প্ল্যান মোড |
| --- | --- | --- |
| `write_file` | একটি ফাইল তৈরি বা ওভাররাইট করুন। | না |
| `replace` | একটি ফাইলের ভিতরে টেক্সট রিপ্লেস করুন। | না |
| `apply_patch` | স্ট্রাকচার্ড মাল্টি-ফাইল প্যাচ লাগান। | না |

## শেল এবং ব্যাকগ্রাউন্ড প্রসেস

| নাম | উদ্দেশ্য | প্ল্যান মোড |
| --- | --- | --- |
| `run_shell_command` | একটি শেল কমান্ড এক্সিকিউট করুন। | না |
| `execute` | কোডমোড কম্পোজিট এক্সিকিউশন টুল। | না |
| `list_background_processes` | চলমান ব্যাকগ্রাউন্ড শেল লিস্ট করুন। | না |
| `read_background_output` | ব্যাকগ্রাউন্ড শেল থেকে আউটপুট পড়ুন। | না |

## প্লানিং, টাস্ক, এবং কো-অর্ডিনেশন

| নাম | উদ্দেশ্য | প্ল্যান মোড |
| --- | --- | --- |
| `enter_plan_mode` / `exit_plan_mode` | প্ল্যান মোড অন ও অফ স্যুইচ করুন। | না |
| `write_todos` | একটি স্ট্রাকচার্ড টাস্ক লিস্ট মেইন্টেইন করুন। | না |
| `update_topic` | টপিক এবং প্রগ্রেস আপডেট ন্যারেট করুন। | হ্যাঁ |
| `complete_task` | একটি ডেলিগেটেড টাস্ককে কম্প্লিট মার্ক করুন। | না |
| `ask_user` | একটি স্পষ্টকরণ প্রশ্ন করুন। | হ্যাঁ |
| `invoke_agent` | একটি সাবএজেন্ট ইনভোক করুন। | না |

## টাস্ক ট্র্যাকার টুলস

ট্র্যাকার ফিচার সক্রিয় থাকলে উপলব্ধ:

- `tracker_create_task`
- `tracker_update_task`
- `tracker_get_task`
- `tracker_list_tasks`
- `tracker_add_dependency`
- `tracker_visualize`

## ওয়েব, স্কিলস, মেমরি, এবং ডক্স

| নাম | উদ্দেশ্য | প্ল্যান মোড |
| --- | --- | --- |
| `web_search` | ওয়েব সার্চ করুন। | হ্যাঁ |
| `web_fetch` | একটি URL ফেচ ও সারামারি করুন। | না |
| `session_search` | পূর্ববর্তী লোকাল সেশন সার্চ করুন। | না |
| `get_internal_docs` | ডকস রুট পাওয়া গেলে বান্ডেলড ডকুমেন্টেশন পড়ুন। | হ্যাঁ |
| `activate_skill` | স্কিলের পুরো ইনস্ট্রাকশন লোড করুন। | হ্যাঁ |

## MCP-সম্পর্কিত টুলস

| নাম | উদ্দেশ্য | প্ল্যান মোড |
| --- | --- | --- |
| `list_mcp_resources` | MCP রিসোর্স গণনা করুন। | হ্যাঁ |
| `read_mcp_resource` | একটি MCP রিসোর্স পড়ুন। | হ্যাঁ |

MCP সার্ভার দ্বারা অবদানকৃত টুলস সার্ভার প্রিফিক্সসহ নামকৃত হয়। রানিং সেশনে সেগুলো আবিষ্কার করতে `/mcp list` এবং `/mcp schema` ব্যবহার করুন।

## অতিরিক্ত প্ল্যান মোড টুলস

প্ল্যান মোডে `codebase_investigator` সক্রিয় থাকলে রিপোজিটরি অনুসন্ধানে সেটি ব্যবহার করা যায়। M31A-এর ডকুমেন্টেশন বা কনফিগারেশন প্রশ্নের জন্য প্রধান এজেন্ট সরাসরি `get_internal_docs` ব্যবহার করে; আলাদা CLI-help সাবএজেন্ট প্রয়োজন নেই।

## মূল প্যারামিটার

টুল নাম এবং প্যারামিটার কনস্ট্যান্ট `packages/core/src/tools/definitions/base-declarations.ts`-এ রেজিস্টার্ড; आधিকারিক विवरण `definitions/model-family-sets/default.ts`-এ।

| টুল | উল্লেখযোগ্য প্যারামিটার |
| --- | --- |
| `grep_search` | `pattern`, `include_pattern`, `exclude_pattern`, `names_only`, `max_matches_per_file`, `total_max_matches`, `fixed_strings`, `context`, `after`, `before`, `no_ignore` |
| `read_file` | `file_path`, `start_line`, `end_line` |
| `run_shell_command` | `command`, `is_background`, `additional_permissions` |
| `replace` | `file_path`, `instruction`, `old_string`, `new_string`, `allow_multiple` |
| `apply_patch` | `patch_text` |
| `execute` | `code` |
| `session_search` | `limit` |
| `read_many_files` | `include`, `exclude`, `recursive`, `useDefaultExcludes` |
| `get_internal_docs` | `path` |
| `activate_skill` | `name` |
| `ask_user` | `questions` সহ `question`, `header`, `type`, `options`, `multiSelect`, `placeholder` |
| `enter_plan_mode` | `reason` |
| `exit_plan_mode` | `plan_filename` |
| `update_topic` | `title`, `summary`, `strategic_intent` |
| `web_fetch` | `prompt` |
| `web_search` | `query` |
| `write_todos` | `todos` সহ `description` এবং `status` |

## টুলস সীমাবদ্ধ করা

```json
{
  "tools": {
    "allowed": ["read_file", "glob", "grep_search"],
    "confirmationRequired": ["run_shell_command", "apply_patch"],
    "exclude": ["web_search"],
    "core": ["list_directory", "glob", "grep_search", "read_file"]
  }
}
`

প্রেসিডেন্স নোটস:

- `confirmationRequired` `allowed`-এর ওপর প্রাধান্য পায়।
- কোর পলিসি ইঞ্জিন দ্বারা ইভ্যালুয়েট করা পলিসি রুল সিম্পল অ্যালোওলিস্টের ওপর প্রাধান্য পায়। [পলিসি ইভ্যালুয়েশন](../concepts/policy-evaluation.md) দেখুন।
- `useWriteTodos` `write_todos`-এর উপলব্ধতা কন্ট্রোল করে।
- `advanced` এবং `admin` সেটিংস টুলসকে আরও সীমাবদ্ধ করতে পারে।

## রানটাইমে টুলস ইনস্পেক্ট করা

```text
/tools list
/tools desc
`

কোন রুল বর্তমানে সক্রিয় সেটি देखने `/policies list` ব্যবহার করুন।

## পরবর্তী ধাপ

কনফিগারেশন উদাহরণের জন্য [বিল্ট-ইন টুলস (গাইড)](../guides/tools.md) এবং পুরো এক্সিকিউশন পাইপলাইনের জন্য [টুল এক্সিকিউশন](../concepts/tool-execution.md) দেখুন।