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
