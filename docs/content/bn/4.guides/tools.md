---
title: বিল্ট-ইন টুলস
description: M31A এজেন্টের জন্য উপলব্ধ বিল্ট-ইন টুল সারফেস এবং টুলস কীভাবে আবিষ্কৃত হয়।
---

টুলস হলো প্রিমিটিভ যা এজেন্ট ওয়ার্কস্পেস ইনস্পেক্ট ও পরিবর্তন করতে ব্যবহার করে। বিল্ট-ইন টুল নাম `packages/core/src/tools/definitions/base-declarations.ts` এবং `packages/core/src/tools/tool-names.ts`-এ ঘোষিত।

## ফাইলসিস্টেম এবং সার্চ

| টুল নাম | উদ্দেশ্য |
| --- | --- |
| `list_directory` | ফাইল ও ডিরেক্টরি লিস্ট করুন। |
| `glob` | গ্লোব প্যাটার্ন দিয়ে ফাইল খুঁজুন। |
| `grep_search` | ripgrep (বা ফলব্যাক ম্যাচার) দিয়ে ফাইল কনটেন্ট সার্চ করুন। |
| `read_file` | একটি ফাইল পড়ুন, অপশনালি লাইন রেঞ্জসহ। |
| `read_many_files` | এক কলেই একাধিক ফাইল পড়ুন। |
| `write_file` | একটি ফাইল তৈরি বা ওভাররাইট করুন। |
| `replace` | একটি ফাইলে টেক্সট রিপ্লেস করুন। |
| `apply_patch` | স্ট্রাকচার্ড মাল্টি-ফাইল पैচ লাগান। |

## শেল এবং ব্যাকগ্রাউন্ড প্রসেস

| টুল নাম | উদ্দেশ্য |
| --- | --- |
| `run_shell_command` | একটি শেল কমান্ড এক্সিকিউট করুন। |
| `list_background_processes` | চলমান ব্যাকগ্রাউন্ড শেল গণনা করুন। |
| `read_background_output` | ব্যাকগ্রাউন্ড শেল থেকে আউটপুট পড়ুন। |
| `execute` | কম্পোজিট অপারেশনের জন্য কোডমোড এক্সিকিউশন টুল। |

শেল আচরণ `tools.shell` দিয়ে কনফিগারেবল: `enableInteractiveShell` (node-pty), `pager`, `showColor`, `inactivityTimeout`, `backgroundCompletionBehavior`, এবং `enableShellOutputEfficiency`।

## ওয়েব এবং এক্সটার্নাল কনটেক্স্ট

| টুল নাম | উদ্দেশ্য |
| --- | --- |
| `web_search` | ওয়েব সার্চ। |
| `web_fetch` | একটি URL ফেচ ও সারামারি করুন। |
| `session_search` | পূর্ববর্তী লোকাল সেশন সার্চ করুন। |
| `get_internal_docs` | ডকস রুট উপলব্ধ থাকলে M31A-এর নিজস্ব বান্ডেলড ডকুমেন্টেশন পড়ুন। |

`get_internal_docs` `docs/sidebar.json` খুঁজে বের করে ডকুমেন্টেশন রুট লোকেট করে এবং এজেন্টকে মার্কডাউন ফাইল সার্ভ করে।

## প্লানিং এবং কো-অর্ডিনেশন

| টুল নাম | উদ্দেশ্য |
| --- | --- |
| `enter_plan_mode` / `exit_plan_mode` | প্ল্যান মোড অন ও অফ স্যুইচ করুন। |
| `write_todos` | একটি স্ট্রাকচার্ড টাস্ক লিস্ট মেইন্টেইন করুন (`useWriteTodos`)। |
| `update_topic` | টপিক ন্যারেট করুন এবং প্রগ্রেস আপডেট করুন। |
| `complete_task` | একটি ডেলিগেটেড টাস্ককে কম্প্লিট মার্ক করুন। |
| `ask_user` | ইউজার থেকে একটি স্পষ্টকরণ প্রশ্ন করুন। |
| `invoke_agent` | একটি সাবএজেন্ট ইনভোক করুন। |

## টাস্ক ট্র্যাকার (এক্সপেরিমেন্টাল)

`tracker_create_task`, `tracker_update_task`, `tracker_get_task`, `tracker_list_tasks`, `tracker_add_dependency`, এবং `tracker_visualize` টাস্ক ট্র্যাকার সক্রিয় থাকলে উপলব্ধ।

## স্কিল এবং MCP

| টুল নাম | উদ্দেশ্য |
| --- | --- |
| `activate_skill` | ডিমান্ড অনুযায়ী একটি এজেন্ট স্কিল লোড করুন। |
| `list_mcp_resources` | MCP সার্ভার দ্বারা এক্সপোজড রিসোর্স লিস্ট করুন। |
| `read_mcp_resource` | একটি নির্দিষ্ট MCP রিসোর্স পড়ুন। |

MCP সার্ভার দ্বারা অবদানকৃত টুলস সার্ভার নাম দিয়ে প্রিফিক্সড হয়। [MCP](/bn/guides/mcp) দেখুন।

## টুল ডিসকভারি এবং সীমাবদ্ধতা

- `tools.allowed` নামকৃত টুলের জন্য কনফার্মেশন বাইপাস করে।
- `tools.confirmationRequired` অন্যথায় অনুমোদিত টুলের জন্যও কনফার্মেশন বাধ্য করে।
- `tools.exclude` টুলসকে ডিসকভারি থেকে সরিয়ে দেয়।
- `tools.core` বিল্ট-ইন টুল সেটকে সীমাবদ্ধ করে।
- `tools.useRipgrep` কনটেন্ট সার্চের জন্য ripgrep সিলেক্ট করে।
- `tools.truncateToolOutputThreshold` প্রদর্শিত আউটপুট ক্যাপ করে (ডিফল্ট `40000` ক্যারেক্টার)।
- `tools.disableLLMCorrection` ব্যর্থ এডিট টুলের রিট্রাই আচরণ কন্ট্রোল করে।

CLI-তে বর্তমান সেশনে উপলব্ধ টুলস দেখতে `/tools list` এবং `/tools desc` ব্যবহার করুন। টুল কল কীভাবে অনুমোদিত হয় তার জন্য [আপ্রুবাল মোড](/bn/guides/approval-modes) দেখুন।