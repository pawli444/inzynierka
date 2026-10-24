import { Writable } from 'node:stream';
import { createLogger } from '../src/logger.ts';

describe('structured logger', () => {
  it('redacts passwords, tokens, authorization headers, and cookies', async () => {
    let output = '';
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        output += chunk.toString();
        callback();
      },
    });
    const logger = createLogger({ service: 'test-service', level: 'info', destination });

    logger.info(
      {
        password: 'secret-password',
        token: 'secret-token',
        req: { headers: { authorization: 'Bearer secret', cookie: 'session=secret' } },
      },
      'Sensitive request data',
    );
    await new Promise((resolve) => logger.flush(resolve));

    expect(output).toContain('[REDACTED]');
    expect(output).not.toContain('secret-password');
    expect(output).not.toContain('secret-token');
    expect(output).not.toContain('Bearer secret');
    expect(output).not.toContain('session=secret');
  });
});
