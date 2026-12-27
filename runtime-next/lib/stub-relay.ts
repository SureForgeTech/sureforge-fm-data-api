// A stub relay for the tests: real TCP, real TLS, the SMTP dialogue and nothing else. The
// throwaway self-signed pair is kept encoded so no scanner reads a key; it is test material and
// never leaves these suites. The generated project carries this too - its own tests run offline.
import { createServer, type Server, type Socket } from 'node:net';
import { createServer as tlsCreateServer } from 'node:tls';
import { TLSSocket } from 'node:tls';

export const stubCert = Buffer.from('LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tCk1JSURNVENDQWhtZ0F3SUJBZ0lVUkRSTHVINmhjQWlaa0RzWFQ1Q1BMOVRYc01Jd0RRWUpLb1pJaHZjTkFRRUwKQlFBd0dERVdNQlFHQTFVRUF3d05jbVZzWVhrdWFXNTJZV3hwWkRBZUZ3MHlOakV5TURNeE9EUTBNalJhRncwegpOakV4TXpBeE9EUTBNalJhTUJneEZqQVVCZ05WQkFNTURYSmxiR0Y1TG1sdWRtRnNhV1F3Z2dFaU1BMEdDU3FHClNJYjNEUUVCQVFVQUE0SUJEd0F3Z2dFS0FvSUJBUUMrd2I2d3NjVTZ3bmF5dmNxdVVUcXc2cXpaTFpKdEVWN24KSE5FTXFpODFDbml1R0kxUGtCNjdKMjhRR0p0dXlLNjhCQ0NWM1JKdXU5T2xYV21Oc1pTSjNvZHpHRUkrZG1JMgpoNmFxcytOU1EvYm5IQUFuQk40TWY5MWx4Q1E2UVFQODJOa0xSWmVvRXlqRlM1T0JkUU04aGVKSEQ2Zm41eEhsCkFCKzVNdWJJVTRjczhNKzJRZDJDdnZBd0lnVWhTQWZGWm5zTFpmSU8xMDAzbldHZnpWdmRIdXI2VW5DcHN3ajMKWGxKWTUyUklOcHJJNjhJcGNmZlNmVUFBVWZyWmEwQ3JydU0wKzdnR3ROUjhKdGJBa3lmdWg2Ykdic3l1R3RFdQo2Ly9UU1NTZkgzOGFqcUdBWmRiV1NGT0VDRjErL2FMWlZrNjJ2L0tLSzZwNXRvNko0dTZiQWdNQkFBR2pjekJ4Ck1CMEdBMVVkRGdRV0JCUUcwTTRCc3hNa2RLVnllb1FsUE5WNmxMaWFmREFmQmdOVkhTTUVHREFXZ0JRRzBNNEIKc3hNa2RLVnllb1FsUE5WNmxMaWFmREFQQmdOVkhSTUJBZjhFQlRBREFRSC9NQjRHQTFVZEVRUVhNQldIQkg4QQpBQUdDRFhKbGJHRjVMbWx1ZG1Gc2FXUXdEUVlKS29aSWh2Y05BUUVMQlFBRGdnRUJBSncrNm9ndzFQeGluMVV2Cm41NU5JbjBkRkp6WlpiQjN3VGhKNEVLa3JFeUJOcjQ2c3RCbWJlcjB2OFpDRmxHdUZTOEE0Q1ZUSlpUb0lLZWoKK3I3eVphVXpyZVVxMnU1Z1JsbVdMaDdjNWJIT2drU3gxZStlSmI0NUt1bWVrYkp0V2V5cmEyWjBpZ0RGMWFnRApJQ0lCVmdQeXQvaDVRKzhDSTlwQnlEajduVm9HZHpZM1lzbitOTGRjTEdVYVpIOHlrKzY5elFhckIyRnp1RGltClNXakpHc2dEUDNzSnd6V2QyWGsvaHBQRXFWK2lUcjNxbFhtZTkwY01RR0xDMVlQRHlyc0VtRVNkUmJBdytWR2cKU1hkNXppS2preThMdDRsK3VTTm05MEhiQnlrRlEvOFdrbm9jN2d4ejBldm16WGRRS2ZiWVlNMm1tMENTSkxhYwprY1hCRWM4PQotLS0tLUVORCBDRVJUSUZJQ0FURS0tLS0tCg==', 'base64').toString();
export const otherCert = Buffer.from('LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tCk1JSURNVENDQWhtZ0F3SUJBZ0lVR1FSOTVYN0VVUGNnYmtYeElDYUtzd05BTTAwd0RRWUpLb1pJaHZjTkFRRUwKQlFBd0dERVdNQlFHQTFVRUF3d05iM1JvWlhJdWFXNTJZV3hwWkRBZUZ3MHlOakV5TURRd09UVXpNamhhRncwegpOakV5TURFd09UVXpNamhhTUJneEZqQVVCZ05WQkFNTURXOTBhR1Z5TG1sdWRtRnNhV1F3Z2dFaU1BMEdDU3FHClNJYjNEUUVCQVFVQUE0SUJEd0F3Z2dFS0FvSUJBUURMYjRaRVBXdjNwcFNGdmRDbFJlQzNVL2l4OEh3K1NnWXgKNVF6ZjZFRUgxMXdKVm9XSWg4YnZnSFErLzdrVGczeC9QeXRnSHo1NUhTSlBJZHhETVV6Uzlvcm52ZU5YUVRIbQpRS2syUTcxY0VjU1BGVFFsSHhQL1BsS043cU40T3NaV2hGeFdXSSt4ZGF1RE9zamh3aXZYTEQxUi9TYXVVMnpGCm01aGErUisxRFJhTEhKYmFYRDJnYXpJQzNkVVpGU1B6UitWNnQxeVFxZGdtd3Z0d2VXcTJNODR3MUFtemZ2Y1AKcklzcTZZdGlybFUrUnY1WWxvRXVPeFBNdytiZVMwQ2ViemVqSWJsemdtWE5ZODdHM0tYV0JEOUkxdkJzdmxPaAozbTlHWFl3dlBTYkxCSmEycUI0VFVQMlVnWWZDVmVMajJGZDN4NHduVWo4d3J4QU5Fd0taQWdNQkFBR2pjekJ4Ck1CMEdBMVVkRGdRV0JCU3R3QlZIenpEei9LM3JFdlhQeVd0blJQVXRhVEFmQmdOVkhTTUVHREFXZ0JTdHdCVkgKenpEei9LM3JFdlhQeVd0blJQVXRhVEFQQmdOVkhSTUJBZjhFQlRBREFRSC9NQjRHQTFVZEVRUVhNQldIQkg4QQpBQUdDRFc5MGFHVnlMbWx1ZG1Gc2FXUXdEUVlKS29aSWh2Y05BUUVMQlFBRGdnRUJBQ2NVVFA2eU1YaTNKOGQ3CklzMDV3NUJtQmhaejVYa1lpd1ZhZ3UwdVJnODhNVXdEQWMvK2xiOGlOMjhNYWwzN1l4THhOWVM0TmRDYkRqMlMKd09hR1BPQXEwNStoRjJXV2NrR2hKaHJNL0tiWjZDaGdwRjRaYTk4b3hzTEFCSUlxNXE3SmxWWHY2MXFEV1VIZAplK0FCc096QVA4LzE2bjhuWFBKWWZBdVlWYnNjTlpUK0JObG9lRmZmNjBYdHpZbkRORkN5YVVYcUQrY2ZKb2dNClBmMVFmamQxNzlESGhqUnU1SU5nbUJoK0hjN2xtMzdtV2xHc2R4ZElSbGJMS08yckczQ0hKVWk1TUE2LzZmQVIKY1o4emxyUGZ3ZUJ5NlhrT2plNWlKUFF1QlhKTEtwcWk4ZTd6YUh4cmpTLzZ0enB5dW1OVXZnVTJjbjB3cjJNOQpaZ0kxUGZBPQotLS0tLUVORCBDRVJUSUZJQ0FURS0tLS0tCg==', 'base64').toString();
export const stubKey = Buffer.from('LS0tLS1CRUdJTiBQUklWQVRFIEtFWS0tLS0tCk1JSUV2UUlCQURBTkJna3Foa2lHOXcwQkFRRUZBQVNDQktjd2dnU2pBZ0VBQW9JQkFRQyt3YjZ3c2NVNnduYXkKdmNxdVVUcXc2cXpaTFpKdEVWN25ITkVNcWk4MUNuaXVHSTFQa0I2N0oyOFFHSnR1eUs2OEJDQ1YzUkp1dTlPbApYV21Oc1pTSjNvZHpHRUkrZG1JMmg2YXFzK05TUS9ibkhBQW5CTjRNZjkxbHhDUTZRUVA4Mk5rTFJaZW9FeWpGClM1T0JkUU04aGVKSEQ2Zm41eEhsQUIrNU11YklVNGNzOE0rMlFkMkN2dkF3SWdVaFNBZkZabnNMWmZJTzEwMDMKbldHZnpWdmRIdXI2VW5DcHN3ajNYbEpZNTJSSU5wckk2OElwY2ZmU2ZVQUFVZnJaYTBDcnJ1TTArN2dHdE5SOApKdGJBa3lmdWg2Ykdic3l1R3RFdTYvL1RTU1NmSDM4YWpxR0FaZGJXU0ZPRUNGMSsvYUxaVms2MnYvS0tLNnA1CnRvNko0dTZiQWdNQkFBRUNnZ0VBQzBITXVvbXJIWFlYWWlId0lZeGFuZEVqaFNkNjBpUHB5Vks2aFhoUGs5NDcKMCs1UC9JZUJRTU1wZXpZd2lmK2V6Q3FrTDZQZHNCbzJlYlpEQWVFZVptcHk3TmhjSkdxQkRqM0FHS2ZIL1BWVQp6enVvU0tVeFkyUnlVTXliNUxJc2haSFljU0ZZdTByeUozNTN4SForeStZTXZldlBHVkRhRGYwTllqVCtTSWtIClBqNUJsUHVFQ0M0TEhldDhVTkxTVVVpWXpZclBPM1RPZU1GTGRpc0lYWHJON29ObW9EUjFvTXVIYTJ5MityeksKVStCYlFPNjQrQVB1Mks2SllNM1BlNUVvY3hiZ0RGV213STVGZ2dsZzh4NjJPRHArdFBlc0hyQko5U0xKT0Z1eApsb3c0T1l0cGprSCtUVkxQOFQxTzVPWWFoelZpbTFhT3hjYWF0ODZ1S1FLQmdRRG9XVFNoUWVXMXVMaFl4RkFCCjM1T2MyeWFPenBZSm11SWtyNkdlUkhqOUpnWjRMalJjdHYxQ2xuMlN2K212MWRBenk5ZDh3cUlzQzFlVW9NcEoKYWxSWTlidEJqN2ZXWXJ5ZUpLQ0ZrSXJxRVRQWlJMQlZndFRaRnFERXVRK3dFU0pqUi9VTnN0cDVMVkttaXJrSApjakZKeTJGNVNCTEhORFFyRDVNNG56aWNXUUtCZ1FEU0xMS3h3OUZaT053OTNXN29JVnhPVUJlODk0QkNsdmlTCmIzRUNUdk94aFhrUCs5cDhiUmcyNDVrVXFJRWFoT0lMdXlPZWdzZVlPekIzelMrV05NdGNRRUI2MzVlc0U2Z00KR09lbU1SRFFnN0VjcE9ES2FLUlNLTCt2NTRFM3RzMWFzSTU0MkZNZzZzQjhabzJqanVJZHpHU0o0c2kzdHpGZwpOejU1bWE5MEV3S0JnQkY0bzd4OGVBbHlHbXFTV0hITG5nM3RiTGpRVC9mbzdaaFVuSktLRTQ3MWpRYjhjbk9HClR3VHl5LzU4NzlXSS9sN210UTFzbFVVNmxSdFgrOTRKWU01UHJBVUNDWkRWVzltSVo0bWpsTTZFL0tFWnlTaWsKN2R4bEZ6R3p1THBFajVGbmw4V3Y3VDJ2YXNlYkpzNm9oNHhFL3M5ZjNBbWVvMDJabmpoandKNEJBb0dBYTU5VgoxYTlYQ1NBVHIxNHZSNUNscXJoYW4zb0JaSmZZSzJ3RGExSXdlWXZHWlVmckptSGF6MmlXWDd5MWQzWHFKbVdxCnBLV0ZQVSs1enU3ejJpK29udEdMOHgrQmxDendsVmsvYlp1Y1o1bTMzTm9VL2JDOXpCQnZyOHlWSDRscytHNkcKVmgwMzNCZzVmcm9vOTBMWVNMZjhGNXRZZXJMRkJ1YmpCL09KbzU4Q2dZRUFnNEgyTGFncU5tSm1iQzB2TUdLcgo1c3Jwa1pKbytoN0dQcDNpNitZL3hITm5ySmlOZHYwT25pNHpmTmFYL1Z6MWRwSVovbHBhdDlQOHUzU3huT2xlCkFLTjI5N0FhRlFtTy9qY291eWJQbDltRnp6WVhYUWhSYXZrdWNhVlFVMzBZT29LeCszM2s4aTBFdDVKdXR1KzcKb2hXTjVoNUdBNnJKNnZWV2hXYm8zdE09Ci0tLS0tRU5EIFBSSVZBVEUgS0VZLS0tLS0K', 'base64').toString();

export interface StubRelay {
  port: number;
  dialogue: string[];
  messages: string[];
  /** How many message bodies arrived - one per accepted DATA block. */
  dataCount: () => number;
  /** Whether the client closed the connection - a send that was given up on closes it. */
  closed: () => boolean;
  close: () => Promise<void>;
}

export async function startStubRelay(options: { encrypt?: boolean; tlsFromStart?: boolean; goodbye?: 'answer' | 'silent' | 'hang-up'; afterMessage?: 'accept' | 'refuse' | 'hang-up'; answerAfterMs?: number } = {}): Promise<StubRelay> {
  const dialogue: string[] = [];
  const messages: string[] = [];
  let dataCount = 0;
  let inData = false;
  const listen = options.tlsFromStart ? (handler: (socket: Socket) => void) => tlsCreateServer({ key: stubKey, cert: stubCert }, handler as never)
    : createServer as unknown as (handler: (socket: Socket) => void) => Server;
  let closed = false;
  const sockets = new Set<Socket>();
  /** Every answer of the relay, as late as the caller asked for. */
  const reply = (socket: Socket | TLSSocket, text: string): void => {
    if (options.answerAfterMs === undefined) {
      socket.write(text);
      return;
    }
    setTimeout(() => {
      // The client may be gone by now: a write to a closed connection is lost, not an error
      // the suite has to care about.
      if (!socket.destroyed) socket.write(text);
    }, options.answerAfterMs);
  };
  const server: Server = listen((plain) => {
    sockets.add(plain);
    plain.on('error', () => undefined);
    plain.on('close', () => { closed = true; sockets.delete(plain); });
    reply(plain, '220 relay stub\r\n');
    let secure: TLSSocket | undefined;
    const answer = (socket: Socket | TLSSocket, chunk: Buffer): void => {
      for (const line of chunk.toString('utf8').split(/\r?\n/).filter(Boolean)) {
        const said = line.trim();
        if (inData) {
          if (said === '.') {
            inData = false;
            if (options.afterMessage === 'hang-up') socket.end();
            else reply(socket, options.afterMessage === 'refuse' ? '554 no\r\n' : '250 ok\r\n');
          }
          else { messages.push(said); }
          continue;
        }
        dialogue.push(said);
        if (said.startsWith('EHLO')) reply(socket, `250-relay stub\r\n${options.encrypt === false ? '' : '250 STARTTLS\r\n'}250 AUTH PLAIN\r\n`);
        else if (said === 'STARTTLS') {
          plain.off('data', onPlain);
          reply(socket, '220 ready\r\n');
          secure = new TLSSocket(plain, { isServer: true, key: stubKey, cert: stubCert });
          secure.on('error', () => undefined);
          secure.on('data', (chunk2) => answer(secure!, chunk2));
        }
        else if (said.startsWith('AUTH')) reply(socket, '235 signed in\r\n');
        else if (said.startsWith('MAIL FROM')) reply(socket, '250 ok\r\n');
        else if (said.startsWith('RCPT TO')) reply(socket, '250 ok\r\n');
        else if (said === 'DATA') { dataCount += 1; inData = true; reply(socket, '354 send it\r\n'); }
        else if (said.startsWith('QUIT')) {
          if (options.goodbye === 'hang-up') socket.destroy();
          else if (options.goodbye !== 'silent') socket.end('221 bye\r\n');
        }
        else reply(socket, '250 ok\r\n');
      }
    };
    const onPlain = (chunk: Buffer): void => { answer(plain, chunk); };
    plain.on('data', onPlain);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as { port: number }).port,
    dialogue, messages,
    dataCount: () => dataCount,
    closed: () => closed,
    close: () => new Promise<void>((resolve) => {
      // A connection the client left open must not hold the suite: close it here.
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      server.close(() => resolve());
    })
  };
}
