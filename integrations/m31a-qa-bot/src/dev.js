import { createServer } from 'node:http';
import handler from '../api/webhook.js';

const port = Number(process.env.PORT ?? 3000);
const server = createServer((req, res) => {
  void handler(req, res);
});
server.listen(port, () => {
  console.log(`m31a-qa-bot dev server listening on http://localhost:${port}`);
});
