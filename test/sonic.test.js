// -----------------------------------------------------------------------------
// src/sonic.js against a real local HTTP server (gladys-testkit): headers of
// the spec, one connection per request, answers bounded in size and time,
// a read cut by a shutoff, "may have left" told apart from "never left".
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { MEDIA } from '../src/constants.js';
import { SonicError, sonicRequest } from '../src/sonic.js';
import { httpServer, reply } from './kit/index.mjs';
import { deviceState, fakeSonic } from './helpers/app.js';

const target = (srv) => ({ host: '127.0.0.1', port: srv.port });

test('GET: the vendor media types accepted, one connection, the JSON read', async (t) => {
  const srv = await httpServer({
    routes: {
      'GET /api/sonic/': reply(200, JSON.stringify(deviceState(fakeSonic())), {
        'content-type': 'application/vnd.wtg.local.device-state.v3+json',
      }),
    },
  });
  t.after(() => srv.close());
  const answer = await sonicRequest(target(srv), {
    path: '/api/sonic/',
    accept: MEDIA.STATE,
    timeout: 2000,
  });
  assert.equal(answer.status, 200);
  assert.equal(answer.json.serialNumber, 'abcdef1234567890');
  const [request] = srv.requests;
  assert.match(request.headers.accept, /^application\/vnd\.wtg\.local\.device-state\.v3\+json/);
  assert.equal(request.headers.connection, 'close');
});

test('PUT: the body and the content type of the spec; 204 without a body', async (t) => {
  const srv = await httpServer({ routes: { 'PUT /api/sonic/valve': reply(204) } });
  t.after(() => srv.close());
  const answer = await sonicRequest(target(srv), {
    method: 'PUT',
    path: '/api/sonic/valve',
    contentType: MEDIA.VALVE_CHANGE,
    body: { state: 'close' },
    timeout: 2000,
  });
  assert.deepEqual(answer, { status: 204, json: undefined });
  assert.equal(srv.requests[0].headers['content-type'], MEDIA.VALVE_CHANGE);
  assert.deepEqual(srv.requests[0].json, { state: 'close' });
});

test('bounded: an oversized answer is cut, a silent one times out (may have left)', async (t) => {
  const srv = await httpServer({
    routes: {
      '/big': { ok: true },
      '/silent': 'silent',
      '/bad': reply(200, '{', { 'content-type': 'application/json' }),
    },
    bigBody: 0,
  });
  t.after(() => srv.close());
  srv.bigBody = 64 * 1024;
  await assert.rejects(
    sonicRequest(target(srv), { path: '/big', timeout: 2000 }),
    (err) => err.code === 'TOO_BIG',
  );
  srv.bigBody = 0;
  const started = performance.now();
  await assert.rejects(
    sonicRequest(target(srv), { path: '/silent', timeout: 300 }),
    (err) => err instanceof SonicError && err.code === 'TIMEOUT' && err.sent === true,
  );
  assert.ok(performance.now() - started < 1500);
  await assert.rejects(
    sonicRequest(target(srv), { path: '/bad', timeout: 2000 }),
    (err) => err.code === 'BAD_ANSWER',
  );
});

test('a read cut by a shutoff: rejected at once, its connection closed first', async (t) => {
  const srv = await httpServer({ routes: { '/stuck': 'silent' } });
  t.after(() => srv.close());
  const controller = new AbortController();
  const pending = sonicRequest(target(srv), {
    path: '/stuck',
    timeout: 10_000,
    signal: controller.signal,
  });
  const deadline = performance.now() + 2000;
  while (srv.requests.length === 0 && performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const started = performance.now();
  controller.abort();
  await assert.rejects(pending, (err) => err.code === 'ABORTED' && err.sent === true);
  assert.ok(performance.now() - started < 500);
});

test('nothing listening: refused, never left', async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  await assert.rejects(
    sonicRequest(
      { host: '127.0.0.1', port },
      { method: 'PUT', path: '/api/sonic/valve', body: {}, contentType: 'x', timeout: 2000 },
    ),
    (err) => err.code === 'NETWORK' && err.sent === false,
  );
});
