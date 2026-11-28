// Writes engine.schema.json (JSON Schema 2020-12) from the built Zod schemas so the Python
// engine and grid-refs tests can validate their output against the same contract.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import * as c from '../dist/index.js';

const defs = {
  AnalyzeResult: c.AnalyzeResult,
  MatchCommandResult: c.MatchCommandResult,
  SelftestResult: c.SelftestResult,
  EngineError: c.EngineError,
  RefSourceIndex: c.RefSourceIndex,
  RefsListResult: c.RefsListResult,
  RefsIngestResult: c.RefsIngestResult,
  RefsSyncResult: c.RefsSyncResult,
};

export function buildEngineSchema() {
  const $defs = {};
  for (const [name, schema] of Object.entries(defs)) {
    const { $schema: _ignored, ...json } = z.toJSONSchema(schema, {
      target: 'draft-2020-12',
      io: 'output',
      reused: 'inline',
    });
    $defs[name] = json;
  }
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://ear-witness.local/engine.schema.json',
    title: 'Ear Witness engine and grid-refs JSON contract',
    description:
      'Generated from packages/contracts/src by scripts/gen-engine-schema.mjs. Do not edit by hand.',
    oneOf: Object.keys(defs).map((name) => ({ $ref: `#/$defs/${name}` })),
    $defs,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = new URL('../engine.schema.json', import.meta.url);
  writeFileSync(out, JSON.stringify(buildEngineSchema(), null, 2) + '\n');
}
