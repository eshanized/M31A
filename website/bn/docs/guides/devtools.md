---
title: M31A DevTools ইন্সপেক্টর
description: Network activity, console log এবং session পরীক্ষা করতে সমন্বিত DevTools UI চালু করুন।
---

M31A-তে CLI session-এর activity পরীক্ষা করার integrated developer-tools inspector আছে। এতে Network view, Console view, session connection status এবং JSONL log import/export রয়েছে। এটি local development ও troubleshooting-এর জন্য; default-ভাবে বন্ধ।

## DevTools চালু করুন

M31A settings-এ \`general.devtools\` কে \`true\` করুন:

\`\`\`json
{
  "general": {
    "devtools": true
  }
}
\`\`\`

একটি interactive M31A session শুরু করুন। CLI local buffer-এ activity capture শুরু করে। DevTools server শুরু বা সংযোগ করতে এবং network transport যুক্ত করতে **F12** চাপুন।

Default address \`http://localhost:25417\`। Service loopback interface (\`127.0.0.1\`)-এ bind করে, তাই একই machine থেকে ব্যবহারের জন্য। DevTools interactive CLI path-এ initialize হয়; headless \`m31a -p\` run-এ UI স্বয়ংক্রিয়ভাবে খুলবে না।

## কী দেখা যায়

**Network** activity event এবং request/response তথ্য দেখায়; উপলভ্য হলে streamed chunk ও duration tracking-ও দেখায়।

**Console** \`log\`, \`warn\`, \`error\`, \`debug\` ও \`info\` level-এর captured message দেখায়।

**Sessions and logs** একাধিক CLI session, live connection status, JSONL activity-log import এবং বর্তমান session log export সমর্থন করে।

Server-এর WebSocket ingestion endpoint \`/ws\` এবং event stream \`/events\`। এগুলো implementation endpoint; সাধারণ ব্যবহারকারীদের UI ব্যবহার করা উচিত।

## সমস্যা সমাধান

| সমস্যা | পরীক্ষা |
| --- | --- |
| F12-তে DevTools খোলে না | \`general.devtools\` true এবং session interactive কিনা দেখুন। |
| পৃষ্ঠা লোড হয় না | Port 25417 ব্যবহৃত হচ্ছে কিনা ও local DevTools reachable কিনা দেখুন। |
| Network activity নেই | F12 চাপুন; UI খোলার আগে activity buffer-এ থাকতে পারে। |
| অন্য instance চলছে | M31A default port পরীক্ষা করে বিদ্যমান local instance-এ যুক্ত হতে পারে। |
| Log শেয়ার করবেন | Export করা log-এ secret আছে কিনা আগে দেখুন। |

Inspector local machine-এ রাখুন; port অবিশ্বস্ত network-এ প্রকাশ করবেন না। Raw activity log শেয়ারের আগে authorization data, URL, request content এবং sensitive তথ্য পরীক্ষা করুন।

সম্পর্কিত: [কনফিগারেশন](./configuration.md), [Telemetry](../reference/telemetry.md), [সমস্যা সমাধান](./troubleshooting.md)।
