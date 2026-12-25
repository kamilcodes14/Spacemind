import { execFileSync } from 'node:child_process';
import test from 'node:test';

test('bundled Supabase client only starts guest workspaces', () => {
  execFileSync(process.execPath, ['tests/supabase/guest-session.cjs'], {
    timeout: 30000,
  });
});
