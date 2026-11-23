/** HTTPS fixture for the real Groq client; only used by the private I-127 stack. */
import { createServer } from 'node:https';
import { readFileSync } from 'node:fs';

const key = process.env.FIXTURE_GROQ_KEY;
if (!key) throw new Error('Missing synthetic provider key');
createServer(
  {
    key: readFileSync('/run/provider-certs/privkey.pem'),
    cert: readFileSync('/run/provider-certs/fullchain.pem'),
  },
  async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/health') return res.end('{"status":"ok"}');
    if (req.headers.authorization !== `Bearer ${key}`) {
      res.writeHead(401);
      return res.end('{}');
    }
    if (req.method !== 'POST' || req.url !== '/openai/v1/chat/completions') {
      res.writeHead(404);
      return res.end('{}');
    }
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 128000) {
        res.writeHead(413);
        return res.end('{}');
      }
    }
    try {
      const parsed = JSON.parse(body);
      if (!Array.isArray(parsed.messages) || !parsed.messages.length)
        throw new Error('Missing messages');
      res.end(
        JSON.stringify({
          choices: [{ message: { content: 'Uwzględniaj różnorodne warzywa w jadłospisie.' } }],
          usage: { total_tokens: 40 },
        }),
      );
    } catch {
      res.writeHead(400);
      res.end('{}');
    }
  },
).listen(443, '0.0.0.0');
