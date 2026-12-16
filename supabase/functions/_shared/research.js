import { verifyCatalogue } from './catalogue.js';
import { modelCandidates, completionBody, routerEnv } from './models.js';
import { PAPER_TASKS, validatePaperRequest } from './paper-tools.js';
import { rerankSources, verifyClaims } from './evidence.js';
import {
  dedupeSources,
  paperFirstOrder,
  evidenceCoverage,
  guardClaimNumbers,
  supportLink,
  classifySource,
  canonicalKey,
} from './evidence-quality.js';
import { streamCompletion } from './stream.js';
import { scienceInstructions, toolResult, explicitAsteroidRequest } from './science-tools.js';
import { HttpError, fetchJSON, safeURL } from './http.js';
import { queryProvider } from '../space-data/providers.js';
import { cachedProvider } from './provider-cache.js';

// TEMPORARY STUB — full file follows in next commit if truncated.
export function validateQuestion() { throw new Error('research.js restore in progress'); }
export async function research() { throw new Error('research.js restore in progress'); }
export async function searchWeb() { return []; }
export async function groq() { return ''; }
