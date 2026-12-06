import test from 'node:test';
import assert from 'node:assert/strict';
import {encryptCheckpoint,decryptCheckpoint} from '../../scripts/evaluation-checkpoint.mjs';

const password='test-only-long-password-for-evaluation';

test('checkpoint encryption round-trips without exposing report text',()=>{
  const report={results:[{id:'q1',answer:'private captured answer',citations:[{snippet:'private source passage'}]}]};
  const encrypted=encryptCheckpoint(report,password);
  assert.ok(encrypted.startsWith('spacemind-evaluation-checkpoint-v1:'));
  assert.ok(!encrypted.includes('private captured answer'));
  assert.deepEqual(decryptCheckpoint(encrypted,password),report);
});

test('checkpoint authentication rejects wrong passwords and tampering',()=>{
  const encrypted=encryptCheckpoint({secret:'test'},password);
  assert.throws(()=>decryptCheckpoint(encrypted,'another-long-password-for-test'));
  const tampered=encrypted.slice(0,-4)+'AAAA';
  assert.throws(()=>decryptCheckpoint(tampered,password));
});

test('checkpoint encryption rejects weak or absent passwords',()=>{
  assert.throws(()=>encryptCheckpoint({x:1},'short'));
  assert.throws(()=>decryptCheckpoint('invalid','short'));
});
