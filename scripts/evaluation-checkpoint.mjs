import {createCipheriv,createDecipheriv,randomBytes,scryptSync} from 'node:crypto';

const PREFIX='spacemind-evaluation-checkpoint-v1:';
const SALT='spacemind-evaluation-checkpoint-v1:dedicated-eval-account';

function keyFromPassword(password) {
  if(typeof password!=='string'||password.length<16)
    throw new Error('A dedicated evaluation account password of at least 16 characters is required for checkpoint encryption.');
  return scryptSync(password,SALT,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
}

export function encryptCheckpoint(value,password) {
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',keyFromPassword(password),iv);
  const plaintext=Buffer.from(JSON.stringify(value),'utf8');
  const encrypted=Buffer.concat([cipher.update(plaintext),cipher.final()]);
  const tag=cipher.getAuthTag();
  return PREFIX+Buffer.concat([iv,tag,encrypted]).toString('base64');
}

export function decryptCheckpoint(encoded,password) {
  if(typeof encoded!=='string'||!encoded.startsWith(PREFIX))
    throw new Error('Evaluation checkpoint format is invalid or unsupported.');
  const bytes=Buffer.from(encoded.slice(PREFIX.length),'base64');
  if(bytes.length<29)throw new Error('Evaluation checkpoint is truncated.');
  const iv=bytes.subarray(0,12);
  const tag=bytes.subarray(12,28);
  const encrypted=bytes.subarray(28);
  const decipher=createDecipheriv('aes-256-gcm',keyFromPassword(password),iv);
  decipher.setAuthTag(tag);
  const plaintext=Buffer.concat([decipher.update(encrypted),decipher.final()]);
  return JSON.parse(plaintext.toString('utf8'));
}
