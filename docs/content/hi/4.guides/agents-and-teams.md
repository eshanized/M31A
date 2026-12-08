---
title: Agents और teams
description: Specialist subagents उपयोग करें, delegation सीमाएं कॉन्फ़िगर करें और experimental multi-agent teams समन्वित करें।
---

M31A काम को specialized agents को delegate कर सकता है। Subagent सीमित task करके परिणाम caller को लौटाता है। Experimental agent teams parallel काम के लिए durable task coordination और अलग Git worktrees जोड़ती हैं। सामान्य delegation agent availability और permissions पर निर्भर है; durable teams के लिए अतिरिक्त experimental setting चाहिए।

## Agents प्रबंधित करें

Agent support `experimental.enableAgents` से नियंत्रित है (default enabled)। Interactive session में:

```text
/agents list
/agents enable <agent-name>
/agents disable <agent-name>
```

`/agents list` वर्तमान session की registered agent definitions दिखाता है। Registered name से agent enable/disable करें। Disabled या unregistered name invoke नहीं हो सकता।

### बिल्ट-इन विशेषज्ञ एजेंट्स

`AgentRegistry` (`packages/core/src/agents/registry.ts`) इन बिल्ट-इन लोकल एजेंट्स को पंजीकृत करता है:

| एजेंट नाम | भूमिका |
| --- | --- |
| `codebase_investigator` | रीड-ओनली कोडबेस एक्सप्लोरेशन और आर्किटेक्चर मैपिंग। |
| `cli_help` | M31A CLI उपयोग, फ्लैग्स और कॉन्फ़िगरेशन के बारे में प्रश्नों के उत्तर देता है। |
| `generalist` | नेस्टेड डेलीगेशन (`allow_subagents: true`) के साथ सामान्य कार्य निष्पादन। |
| `engineering_researcher` | संरचित साक्ष्य रिपोर्ट के साथ रीड-ओनली रिपॉजिटरी और `.m31a/.space/` रिसर्च। |
| `engineering_plan_reviewer` | PRD/TRD/ADRs और टेस्ट रणनीतियों के विरुद्ध स्वतंत्र प्लान सत्यापन। |
| `engineering_verifier` | `space_validate` के माध्यम से स्वतंत्र डिफ निरीक्षण और जांच निष्पादन। |
| `browser_agent` | एक्सपेरिमेंटल Chrome ब्राउज़र ऑटोमेशन (`agents.browser.enabled` सेट होने पर); [Browser Agent गाइड](/hi/guides/browser-agent) देखें। |

## Delegation boundaries

Main agent `invoke_agent` से focused investigation या implementation delegate करता है। Runtime में `delegate_to_agent` भी उपलब्ध है।

Custom agent के YAML frontmatter में `allow_subagents: true` देने पर nested delegation सक्षम होती है; custom agents में default रूप से बंद है। Built-in `generalist` इसी safety boundary के भीतर इसे enable करता है। Nested invocation अधिकतम दो subagent levels तक सीमित है। Child agents को agent-team tool नहीं मिलता। वे केवल अनुमत tools उपयोग कर सकते हैं और workspace boundaries लागू रहती हैं।

उदाहरण:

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

Delegated task छोटा और स्पष्ट रखें। Expected output, relevant files और edit permission बताएं। Integration से पहले changes और evidence review करें।

## Durable teams सक्षम करें

Durable teams experimental हैं और default रूप से बंद हैं। `experimental.agentTeams` enable करके M31A restart करें:

```json
{
  "experimental": {
    "enableAgents": true,
    "agentTeams": true
  }
}
```

`agent_team` tool registered local agents, teammates, tasks, messages, file ownership और runs समन्वित करता है। Dependency पूरी होने तक teammate task claim नहीं कर सकता। हर teammate अलग Git worktree में चलता है; workspace Git repository होना चाहिए। Workspace-relative file ownership को `ownedPaths` में बताएं; overlapping active ownership अस्वीकार होती है और `ownedPaths` symlinks या generated directories (`node_modules`, `dist`, `build`, `coverage`, `.m31a`, `.git`) में प्रवेश किए बिना सुरक्षित रूप से expand होती हैं।

जब कोई task `task_add` या `task_claim` से सक्रिय होता है, तो M31A Impact `dependsOn` में सूचीबद्ध tasks को छोड़कर सक्रिय (`in_progress` और `blocked`) task सीमाओं के विरुद्ध दोनों दिशाओं की static dependencies जांचता है। पुष्ट static dependencies समानांतर निष्पादन को रोकती हैं; अनिश्चित विश्लेषण को स्वतंत्रता नहीं माना जाता।

## Agent behavior graph primitives

`@m31a/core` में `AgentBehaviorGraph` और `buildAgentBehaviorGraph` स्पष्ट कॉन्फ़िगरेशन से agents, tools, MCP servers, skills, policies और evaluations के बीच deterministic संबंध मॉडल करते हैं और अज्ञात संदर्भों को अनुमान के बजाय अनरिज़ॉल्व्ड रखते हैं।

## रिमोट A2A एजेंट प्रमाणीकरण

रिमोट Agent-to-Agent (A2A) परिभाषाएं रिमोट `AgentCard` सुरक्षा योजना के अनुसार OAuth 2.0, OpenID Connect (`.well-known/openid-configuration` डिस्कवरी और PKCE कॉलबैक प्रमाणीकरण के साथ `OpenIdConnectAuthProvider` के माध्यम से `openIdConnect`), HTTP auth और `header`, `query`, या `cookie` स्थानों में API कीज़ का समर्थन करती हैं।

## Concurrency और recovery

Default team concurrency दो active runs है। एक teammate के runs क्रम से चलते हैं; अलग teammates parallel चल सकते हैं। Team state mutations और settled runs के बाद सुरक्षित रहती है और explicit save/load सपोर्ट करती है। Restart के बाद interrupted runs recover करके queue किए जा सकते हैं; इसका अर्थ task पूरा होना नहीं है।

## अच्छे तरीके

- Independent subsystem या file ownership के आधार पर investigations बांटें।
- एक परिणाम दूसरे से पहले चाहिए तो dependency जोड़ें।
- हर task का सीमित लक्ष्य और completion condition रखें।
- Write scopes overlap न करें; supported होने पर `ownedPaths` दें।
- Changed files, test results और शेष जोखिमों की report लें।
- Integrated changes review करें और repository verification चलाएं।

संबंधित: [Built-in tools](/hi/guides/tools), [Engineering Workspace](/hi/guides/engineering-workspace), [Git worktrees](/hi/guides/worktrees), [Sandboxing](/hi/guides/sandboxing), [Browser Agent](/hi/guides/browser-agent)।
