import { execFileSync } from 'node:child_process';
import test from 'node:test';

test('bundled Supabase client restores guest sessions and owns PKCE exchange', () => {
  execFileSync(
    process.execPath,
    ['tests/supabase/oauth-callback.cjs', '--isolated'],
    { timeout: 30000 },
  );
});
