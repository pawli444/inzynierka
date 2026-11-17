import { Socket } from 'node:net';

export function blockExternalSockets(httpMockActive: () => boolean = () => false) {
  const original = Socket.prototype.connect;
  Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
    // Node also passes a normalized [options, callback] tuple internally.
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const options =
      first && typeof first === 'object' ? (first as { host?: string; path?: string }) : undefined;
    const host =
      options?.host ??
      (typeof first === 'number' && typeof args[1] === 'string' ? args[1] : 'localhost');
    if (
      !httpMockActive() &&
      !options?.path &&
      !['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)
    )
      throw new Error('External socket blocked by the test environment');
    return Reflect.apply(original, this, args) as Socket;
  } as Socket['connect'];
  return () => {
    Socket.prototype.connect = original;
  };
}
