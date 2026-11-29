# Durable agent teams (AC-9)

A self-contained, well-typed team subsystem. It is **additive**: the existing
`invoke_agent` / A2A subagent support is untouched, and a team delegates work
through an injected `runHandler` that a caller may implement with
`invoke_agent`.

## API

```ts
import { createTeam, loadTeam } from './team/index.js';

const team = createTeam({
  teamName: 'authentication',
  maxConcurrentRuns: 2,
  statePath: '/path/to/team.json',
  runHandler: async (run) => `handled ${run.message}`,
});

team.spawnTeammate({ id: 'alice', description: 'implementation' });
const design = team.addTask({
  title: 'design',
  description: 'Design the API',
  createdBy: 'lead',
  assignee: 'alice',
});
const impl = team.addTask({
  title: 'implement',
  description: 'Implement the API',
  createdBy: 'lead',
  dependsOn: [design.id],
});

team.claimTask(design.id, 'alice'); // blocked until dependencies complete
team.completeTask(design.id, 'alice', 'API designed');
team.claimTask(impl.id, 'alice');

team.sendMessage('lead', 'alice', 'constraints', 'Keep it dependency-free');
team.readMailbox('alice'); // unread only, marks read

team.startRun({ agentId: 'alice', message: 'Implement the API' });
await team.awaitAllRuns();
await team.save(); // atomic temp-file + rename, canonical JSON

const restored = await loadTeam('/path/to/team.json', {
  runHandler: async (run) => `handled ${run.message}`,
});
restored.recoverActiveRuns(); // re-queue runs interrupted by the restart
restored.dispatchRuns();
```

## Guarantees

- Task claims are rejected while any `dependsOn` task is missing or incomplete.
- Mailbox reads can be unread-only/limited and mark messages as read.
- `save()` writes canonical JSON via a temp file plus `rename`; reload is
  faithful, so `save -> load -> save` produces byte-identical output.
- No more than `maxConcurrentRuns` runs execute at once; failures and
  cancellations release the slot and let the next queued run start.
- No Cline packages, config/tool graph imports, or runtime dependencies.
