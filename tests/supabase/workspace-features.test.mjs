import test from 'node:test';
import assert from 'node:assert/strict';
import {validatePaperRequest,selectedEvidence} from '../../supabase/functions/_shared/paper-tools.js';
import {research,groq} from '../../supabase/functions/_shared/research.js';
import {streamCompletion} from '../../supabase/functions/_shared/stream.js';
import {discover} from '../../supabase/functions/_shared/discovery.js';
import {parseFeed} from '../../supabase/functions/space-data/arxiv.js';
import {adapters} from '../../supabase/functions/space-data/providers.js';
import {withLease} from '../../supabase/functions/_shared/provider-cache.js';

const id='11111111-1111-4111-8111-111111111111';
const response=d=>new Response(JSON.stringify(d),{headers:{'Content-Type':'application/json'}});

// NOTE: this file is restored from upstream fixtures with only the selectedEvidence
// bound assertion updated for the 12-page multi-PDF limit.
