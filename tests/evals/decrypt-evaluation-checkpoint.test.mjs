import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {encryptCheckpoint} from '../../scripts/evaluation-checkpoint.mjs';

test('local decrypt CLI requires password via environment and writes private report',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spacemind-eval-'));
  try{
    const input=join(dir,'checkpoint.enc');
    const output=join(dir,'report.json');
    const password='long-test-password-for-decrypt-cli';
    const report={status:'captured',results:[{id:'q1',answer:'private answer'}]};
    await writeFile(input,encryptCheckpoint(report,password));
    const child=spawnSync(process.execPath,['scripts/decrypt-evaluation-checkpoint.mjs',input,output],{
      cwd:process.cwd(),env:{...process.env,EVAL_PASSWORD:password},encoding:'utf8',
    });
    assert.equal(child.status,0,child.stderr);
    assert.deepEqual(JSON.parse(await readFile(output,'utf8')),report);
  }finally{await rm(dir,{recursive:true,force:true});}
});
