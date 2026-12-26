import { Logger } from '@nestjs/common';
import { Readable } from 'node:stream';

const SHUTDOWN_MESSAGE = 'POSENGINE_SHUTDOWN';
const logger = new Logger('SupervisorShutdown');

/**
 * Listens for the Rust supervisor's private shutdown line on stdin so Nest
 * closes its HTTP listener and Prisma pool cleanly before force-termination.
 */
export function installSupervisorShutdown(
  app: { close: () => Promise<void> },
  input: Readable = process.stdin,
): void {
  let buffer = '';
  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    input.pause();
    input.destroy();
    void (async () => {
      try {
        await app.close();
      } catch {
        logger.error('NestJS graceful shutdown failed.');
        process.exitCode = 1;
      }
    })();
  };

  input.setEncoding('utf8');
  input.on('data', (chunk: string | Buffer) => {
    buffer = (buffer + chunk.toString()).slice(-128);
    const messages = buffer.split('\n');
    buffer = messages.pop() ?? '';
    if (messages.includes(SHUTDOWN_MESSAGE)) close();
  });
  input.once('end', close);
  input.resume();
}
