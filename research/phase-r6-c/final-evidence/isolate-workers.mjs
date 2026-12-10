import {mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
// Each Node test worker gets a distinct native execution state domain.
process.env.DPM_EXECUTION_STATE_DIR=mkdtempSync(join(tmpdir(),'r6c-worker-state-'));
