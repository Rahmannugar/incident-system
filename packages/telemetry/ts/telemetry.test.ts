import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {tracing, inSpan, traceparent, validTraceparent, SpanKind} from './telemetry.ts';

test('trace context stays isolated across simultaneous async requests', async () => {
  const metricsEndpoint = process.env.INCIDENT_SYSTEM_TELEMETRY_METRICS_ENDPOINT;
  delete process.env.INCIDENT_SYSTEM_TELEMETRY_METRICS_ENDPOINT;
  const endpoint = process.env.INCIDENT_SYSTEM_TELEMETRY_OTLP_ENDPOINT;
  delete process.env.INCIDENT_SYSTEM_TELEMETRY_OTLP_ENDPOINT;
  const shutdown = tracing('telemetry-check');
  try {
    const parents = ['00-0123456789abcdef0123456789abcdef-0123456789abcdef-01', '00-fedcba9876543210fedcba9876543210-0123456789abcdef-01'];
    await Promise.all(parents.map((parent, index) => inSpan('context.check', SpanKind.SERVER, parent, async () => {
      await delay(index ? 5 : 15);
      assert.equal(traceparent()?.split('-')[1], parent.split('-')[1]);
      assert.notEqual(traceparent()?.split('-')[2], parent.split('-')[2]);
    })));
    for (const value of ['', '00-00000000000000000000000000000000-0123456789abcdef-01', parents[0] + '-extra']) assert.equal(validTraceparent(value), false);
    assert.equal(traceparent(), undefined);
  } finally {await shutdown(); if (metricsEndpoint !== undefined) process.env.INCIDENT_SYSTEM_TELEMETRY_METRICS_ENDPOINT = metricsEndpoint; if (endpoint !== undefined) process.env.INCIDENT_SYSTEM_TELEMETRY_OTLP_ENDPOINT = endpoint;}
});


test('unavailable collector does not fail service shutdown or expose exporter errors', async () => {
  const source = `
    import {createServer} from 'node:net';
    import {tracing, inSpan, SpanKind} from ${JSON.stringify(new URL('./telemetry.js', import.meta.url).href)};
    const socket = createServer();
    await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
    const {port} = socket.address();
    await new Promise(resolve => socket.close(resolve));
    process.env.INCIDENT_SYSTEM_TELEMETRY_OTLP_ENDPOINT = 'http://127.0.0.1:' + port + '/v1/traces';
    const shutdown = tracing('telemetry-unavailable-check');
    await inSpan('shutdown.check', SpanKind.INTERNAL, undefined, async () => {});
    await shutdown();
    console.log('shutdown completed');
  `;
  const result = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', source], {
    timeout: 10000,
    env: {...process.env, INCIDENT_SYSTEM_TELEMETRY_ENABLED: 'true', INCIDENT_SYSTEM_TELEMETRY_CONSOLE: 'false', INCIDENT_SYSTEM_TELEMETRY_METRICS_ENDPOINT: ''},
  });
  assert.equal(result.stdout.trim(), 'shutdown completed');
  const warning: unknown = JSON.parse(result.stderr.trim());
  assert.deepEqual(warning, {
    time: (warning as {time: string}).time,
    service: 'telemetry-unavailable-check', level: 'warn', event: 'telemetry.shutdown_incomplete',
    message: 'Telemetry could not finish exporting during shutdown',
  });
  assert.doesNotMatch(result.stderr, /ECONNREFUSED|127\.0\.0\.1|AggregateError/);
});
