/**
 * Monitor over https (#204): the scheme comes from `monitor.hostname`, and
 * `EMULATOR_TLS_INSECURE=1` accepts a self-signed receiver. The certificate below is a throwaway
 * test fixture for `localhost` / 127.0.0.1.
 */
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createDb } from '../db/connection.js';
import { ConfigService } from './config-service.js';
import { InterceptionLogger } from './interception-logger.js';
import { PushEngine } from './push-engine.js';

const KEY = `-----BEGIN PRIVATE KEY-----
MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC28Gk6wwoYoMyM
ks0ZOWSw0dO/MNicaoSiskiNRtFHGupgjl9EM2u56Whtan79NyJGk+eNc4w5qfSF
dUr/UFp+HQO83ZYqx1sgNF3a++YjI57m4sBa+/zRBMXvaHVhg7ZTq4SHke8tqLHH
UHGoGBA7OPuK7I0fsOFB+ZFjYo6D6XMVYCDxQ2BFgfF3tVZvLY3sIpuVuxt9m1DD
7Hk/e2KWHFPCAeSwEIT/LA86UARk4hmAX6moLJ0BqinSdNqAs5w5fMxhcgveovZW
IHm5vv5X4CrpbGOobjqxnmPeLZD7PX5aJ6WDpmL+XUfqvU9OCzLiK0kj91lwzyD5
mrDGLc2dAgMBAAECggEAGYRZ0+MgpWQdzqiAszlY3NESbWNYKM6IHFQsiog2PhTN
sb9/dPk3LYIWbtdL9JtGzKa/cEY4aP1Wfhxo5ElGVhD1/yy+pXjpMl9w4qVVlHvY
zkZn+POXxWVFC//QtP605TbSEEGVexOXY0B1RLJr5oGBlKnU2swb9M062ldaSaEp
UYJxnvWAW1KnXxHxeVMzc8WTbfkL42E1u2AuA3yaNw9kJwRqQepcjXnlbYM0aveC
fjXVKFg2T0HiVpoiT2Ns9jsNFxwQVllsOUB/t/OKwwpveQs6b6/iZanlK8IEECi3
Vz8kSFadpnsl+xfgX5sbj2DDdGBff3hQBL1GOKFigQKBgQD99l15syPwl4JVnhJh
pgisKgTTd5avUYjn2LcQKyxiMPEw+vMRG6RkrBURz6igjNP00fOn6pAVraEtduB8
Ra8zCQVlF9QRrExFyBzkV0wcKZIiSPFuSfOMWKBvo+e47mNRVbkZIjUnjeK6/Bfb
L4M+SG6ercRnvx5DO1CO75R5CwKBgQC4aCpLf1edNfrA/fftAJMMlAKyEA1LadaP
jH/TnlEoK9g6DB7FqVo/BbDlnEw6OWbIqnRtB+qIA+Yj/6x2weBeUIDekHSLwNoN
h67x5j2i0WhmU49StgNJE6TuiwYSr+Rrv7HigA3j/ysKqplVSpGmV4Zel9jFyYTR
4JGEZhGM9wKBgExP9IS2VM1d6ZcqmaFoD+ET+0FEBS6HVJk+YLvmDT8wL7mlHtb8
NGjf4LDqcmRUDPjbAdlqPYOWGgGcYBZXpi6yvkFDaMEqwfySBkSDCubHgxb0Tj/y
ztFUbFk/qkjCsWtmU+l+gvRwyTmguNZvL4POphbeZk86ebCAKVPaIAZDAoGAI2t+
lDnFbmDr5R3i/RbbJ9NWITWMGCwgFjp6Yv9Jv1mMkrm5P2Yj+27wZ2n6CkT0RR7Y
dgjLN4zoK4n0amsa2YLE/frpJ97HA0pIhBYhSKDIWL88DDsBroujZl41sGkwirGr
TUIjaOOeNNJH2WYVS8oL+SdZb8QhSt7DlJa2UEkCgYEAlSPfDCKUqPXQpquhhvu8
VQHotCBtIrmaxS34bJ7aJUYZc5xhbjSg9w9NHKzUFtyFzYIeI889RUI7TcpheR+O
QZIPu75mumBiVUwayXJmt2/vqeBMcRJJnFxeMO8ons/WCLV0ZsZ8ZDZAOXKL1HeP
EkhtSRghLCsm3fGHzwQHOwk=
-----END PRIVATE KEY-----
`;
const CERT = `-----BEGIN CERTIFICATE-----
MIIDBjCCAe6gAwIBAgIUOFnjh1b6BbVSVP8vtJ7i3lP2kwYwDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJbG9jYWxob3N0MCAXDTI2MTIxNDIzMDIxNVoYDzIxMjYx
MTIwMjMwMjE1WjAUMRIwEAYDVQQDDAlsb2NhbGhvc3QwggEiMA0GCSqGSIb3DQEB
AQUAA4IBDwAwggEKAoIBAQC28Gk6wwoYoMyMks0ZOWSw0dO/MNicaoSiskiNRtFH
Gupgjl9EM2u56Whtan79NyJGk+eNc4w5qfSFdUr/UFp+HQO83ZYqx1sgNF3a++Yj
I57m4sBa+/zRBMXvaHVhg7ZTq4SHke8tqLHHUHGoGBA7OPuK7I0fsOFB+ZFjYo6D
6XMVYCDxQ2BFgfF3tVZvLY3sIpuVuxt9m1DD7Hk/e2KWHFPCAeSwEIT/LA86UARk
4hmAX6moLJ0BqinSdNqAs5w5fMxhcgveovZWIHm5vv5X4CrpbGOobjqxnmPeLZD7
PX5aJ6WDpmL+XUfqvU9OCzLiK0kj91lwzyD5mrDGLc2dAgMBAAGjTjBMMB0GA1Ud
DgQWBBSJ7toKeze+qwDAVtaEYxs+djUFrjAPBgNVHRMBAf8EBTADAQH/MBoGA1Ud
EQQTMBGCCWxvY2FsaG9zdIcEfwAAATANBgkqhkiG9w0BAQsFAAOCAQEAUK47e9tB
qzxLGFfbAa4i4vPncWIMhMTY8NHyuQ1vGOCpmR4wSx7gNLQTLeUN1VS77P8FAjex
mTGQ6mQh31WuENJno+SqlqKyxSPYTVJnW35mczTVU1s4lnzrB16C7WLJ7nMnFvgV
vMGs6q2CBqVdfi+ZoLlZtcmI4CJy5jLg4T3iele5vojWUCdEr7bidrAOmw2dRg6v
Ek2LDr5uZzmeVLBaAmxxjTxUmKByVWlgpRBIT0QtvzL4i2PpCj9UOWpGapezsVlV
R1de1QfWhR46zPb4iIEAV/hvfuc+UCcb8vw2QSRj8CI1jn/RO+t4jrOE8SwrIVMB
jSr9ThVexMy/5w==
-----END CERTIFICATE-----
`;

async function harness(hostname: string, port = '8000') {
  const db = createDb({ mode: 'ephemeral' });
  const config = new ConfigService(db);
  await config.set({ monitor: { hostname, port, path: 'api/notifications' } });
  const logger = new InterceptionLogger(db);
  return { db, engine: new PushEngine({ config, logger, sleep: async () => undefined }) };
}

describe('monitor target scheme', () => {
  it('stays http for a bare host and follows an explicit scheme', async () => {
    for (const [hostname, expected] of [
      ['192.168.0.20', 'http://192.168.0.20:8000/api/notifications/dao'],
      ['meuservidor.com', 'http://meuservidor.com:8000/api/notifications/dao'],
      ['https://meuservidor.com', 'https://meuservidor.com:8000/api/notifications/dao'],
      ['HTTPS://meuservidor.com', 'https://meuservidor.com:8000/api/notifications/dao'],
      ['http://10.0.0.2', 'http://10.0.0.2:8000/api/notifications/dao'],
    ] as const) {
      const { db, engine } = await harness(hostname);
      expect(await engine.resolvePushTarget('dao')).toBe(expected);
      db.$client.close();
    }
  });
});

describe('monitor over https', () => {
  let server: Server | undefined;
  afterEach(async () => {
    delete process.env.EMULATOR_TLS_INSECURE;
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = undefined;
  });

  async function listen(): Promise<{ port: number; received: string[] }> {
    const received: string[] = [];
    server = createServer({ key: KEY, cert: CERT }, (req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        received.push(`${req.url ?? ''} ${body}`);
        res.writeHead(200).end('{}');
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    return { port: (server.address() as AddressInfo).port, received };
  }

  it('delivers to a self-signed receiver when EMULATOR_TLS_INSECURE=1', async () => {
    const { port, received } = await listen();
    process.env.EMULATOR_TLS_INSECURE = '1';
    const { db, engine } = await harness('https://127.0.0.1', String(port));
    const outcome = await engine.dispatch('dao', { ok: true });
    expect(outcome.success).toBe(true);
    expect(received).toEqual(['/api/notifications/dao {"ok":true}']);
    db.$client.close();
  });

  it('refuses the self-signed certificate by default', async () => {
    const { port, received } = await listen();
    const { db, engine } = await harness('https://127.0.0.1', String(port));
    const outcome = await engine.dispatch('dao', { ok: true });
    expect(outcome.success).toBe(false);
    expect(outcome.failureCategory).toBe('unreachable');
    expect(received).toEqual([]);
    db.$client.close();
  });
});
