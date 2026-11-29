import {paymentTimeoutDiagnosis} from '../../../scripts/scenarios.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {zodToJsonSchema} from 'zod-to-json-schema';
import {agentReportSchema} from '../src/investigations/box.agent.ts';

test('Codex structured output does not emit unsupported nested schema references',()=>{
  // A real hosted request rejected nested reuse refs from the SDK converter.
  // Fresh schemas preserve the report contract without unsupported $ref paths.
  const schema=zodToJsonSchema(agentReportSchema);
  assert.equal(JSON.stringify(schema).includes('"$ref"'),false);
  assert.ok('type' in schema);
  assert.equal(schema.type,'object');
});


test('Controlled timeout demo requires a causal lock finding with telemetry support',()=>{
  const report={likely_cause:{statement:'A table lock blocked payment reads',evidence_refs:['loki:observed']},observations:[{statement:'payments.attempts had a granted AccessExclusiveLock'}],findings:[]};
  assert.equal(paymentTimeoutDiagnosis(report),true);
  assert.equal(paymentTimeoutDiagnosis({...report,likely_cause:{statement:'The database query timed out',evidence_refs:['loki:observed']}}),false);
  assert.equal(paymentTimeoutDiagnosis({...report,likely_cause:{statement:'A table lock blocked reads',evidence_refs:['sha256:runbook']}}),false);
  assert.equal(paymentTimeoutDiagnosis({...report,observations:[]}),false);
});
