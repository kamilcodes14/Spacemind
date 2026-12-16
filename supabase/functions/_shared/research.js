import { verifyCatalogue } from './catalogue.js';
import { modelCandidates, completionBody, routerEnv } from './models.js';
import { PAPER_TASKS, validatePaperRequest } from './paper-tools.js';
import { rerankSources, verifyClaims } from './evidence.js';
import {
  dedupeSources,
  paperFirstOrder,
  evidenceCoverage,
  guardClaimNumbers,
  ungroundedAnswerNumbers,
  supportLink,
  classifySource,
  canonicalKey,
} from './evidence-quality.js';
import { streamCompletion } from './stream.js';
import { scienceInstructions, toolResult, explicitAsteroidRequest } from './science-tools.js';
import { HttpError, fetchJSON, safeURL } from './http.js';
import { queryProvider } from '../space-data/providers.js';
import { cachedProvider } from './provider-cache.js';

export { verifyClaims } from './evidence.js';
export function validateQuestion(body) {
  const question = typeof body.question === 'string' ? body.question.trim() : '';
  if (!question || question.length > 12000) throw new HttpError(422, 'Enter a question of at most 12,000 characters.');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.chat_id || ''))
    throw new HttpError(422, 'Choose a valid conversation.');
  if (!['technical', 'simple'].includes(body.depth || 'technical'))
    throw new HttpError(422, 'Choose Simple or Technical explanations.');
  if (body.use_web !== undefined && body.use_web !== null && typeof body.use_web !== 'boolean')
    throw new HttpError(422, 'Invalid research mode.');
  return { question, chatId: body.chat_id, depth: body.depth || 'technical', useWeb: body.use_web ?? null, ...validatePaperRequest(body) };
}
export async function groq(messages, env, fetcher = fetch, jsonMode = false, maxTokens = 4096) {
  const candidates = modelCandidates(env);
  if (!candidates.length) throw new HttpError(503, 'Replies are currently unavailable. Please try again later.');
  let last;
  for (const candidate of candidates) {
    let budget = maxTokens;
    for (let attempt = 0; attempt < 2; attempt++) {
      let result;
      try {
        result = await fetchJSON(candidate.url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${candidate.key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(completionBody(candidate, messages, { jsonMode, maxTokens: budget })),
        }, fetcher, 45000);
      } catch (error) { last = error; break; }
      const choice = result.choices?.[0], text = choice?.message?.content;
      if (attempt === 0 && choice?.finish_reason === 'length') { budget = Math.min(Math.max(2048, budget) * 2, 8192); continue; }
      if (typeof text === 'string' && text.trim() && choice?.finish_reason !== 'length') { env.onModel?.(candidate.model); return text; }
      throw new HttpError(503, 'The model could not finish its answer. Please try again.');
    }
  }
  throw last || new HttpError(503, 'Replies are currently unavailable. Please try again later.');
}
async function searchWikipedia(query, fetcher = fetch) {
  const url = new URL('https://en.wikipedia.org/w/api.php');
  url.search = new URLSearchParams({ action: 'query', generator: 'search', gsrsearch: query.slice(0, 300), gsrnamespace: '0', gsrlimit: '5', prop: 'extracts', exintro: '1', explaintext: '1', exchars: '2400', format: 'json', origin: '*' }).toString();
  const result = await fetchJSON(url.toString(), {}, fetcher, 12000);
  return Object.values(result.query?.pages || {}).filter((page) => page.extract && Number.isInteger(page.pageid)).sort((x, y) => x.index - y.index).map((page) => ({ source_file: 'Wikipedia · ' + page.title, title: page.title, origin: 'web', url: 'https://en.wikipedia.org/?curid=' + page.pageid, snippet: page.extract.slice(0, 2400) }));
}
export async function searchWeb(query, env, fetcher = fetch) {
  if (env.TAVILY_API_KEY) {
    try {
      const result = await fetchJSON('https://api.tavily.com/search', { method: 'POST', headers: { Authorization: `Bearer ${env.TAVILY_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query: query.slice(0, 600), search_depth: 'basic', max_results: 5, include_answer: false }) }, fetcher);
      const results = (result.results || []).filter((r) => r.content && safeURL(r.url)).map((r) => ({ source_file: r.title || 'Web source', origin: 'web', url: safeURL(r.url), snippet: r.content.slice(0, 2500) }));
      if (results.length) return results;
    } catch (error) { console.warn(JSON.stringify({ event: 'research_source_fallback', source: 'tavily', status: error?.status || 503 })); }
  }
  try { const fallback = await searchWikipedia(query, fetcher); if (fallback.length) return fallback; } catch { console.warn(JSON.stringify({ event: 'research_source_unavailable', source: 'wikipedia_fallback' })); }
  throw new HttpError(503, 'Live web research could not reach a search provider. Please try again shortly.');
}
export async function searchScholar(query, env, fetcher = fetch) {
  if (!env.SEMANTIC_SCHOLAR_API_KEY) return [];
  const url = new URL('https://api.semanticscholar.org/graph/v1/paper/search');
  url.search = new URLSearchParams({ query: query.slice(0, 500), limit: '5', fields: 'title,abstract,url,year,authors,externalIds' }).toString();
  const result = await fetchJSON(url.toString(), { headers: { 'x-api-key': env.SEMANTIC_SCHOLAR_API_KEY } }, fetcher);
  return (result.data || []).filter((p) => p.abstract && safeURL(p.url)).map((p) => ({ source_file: p.title + (p.year ? ` (${p.year})` : ''), origin: 'semantic_scholar_abstract', url: safeURL(p.url), snippet: p.abstract.slice(0, 5000), title: p.title, authors: (p.authors || []).map((a) => a.name), year: p.year, arxiv_id: p.externalIds?.ArXiv || null, doi: p.externalIds?.DOI || null, paperId: p.paperId }));
}
const SPACE_WEATHER_QUESTION = /\b(solar\s+storms?|geomagnetic|space\s+weather|solar\s+flares?|solar\s+winds?|\bkp\s*(?:index)?\b|magnetic\s+fields?|bz\b|coronal\s+mass\s+ejection|satellite.{0,30}solar)\b/i;
const chatResult = (answer) => ({ answer, citations: [], follow_up_questions: [], confident: true, used_web: false, warnings: [] });
function quickReply(question) {
  const q = question.toLowerCase().trim().replace(/[’']/g, '').replace(/[!.?,]+$/, '').replace(/\s+/g, ' ');
  if (/^(hi|hello|hey|hiya|yo|hi there|hello there|hey there|good morning|good evening)$/.test(q)) return 'Hey! What’s on your mind?';
  if (/^(how (are|r) (you|u)( doing| today)?|howre you|hru|how r u|whats up|sup)$/.test(q)) return 'I’m here and ready to chat! How are you doing?';
  if (/^(?:(?:ok|okay|perfect|great|alright)[, ]+)*(?:thanks|thank you|thank u|thx|ty)(?: bro| so much| a lot)?$/.test(q)) return 'You’re welcome! Happy to help.';
  if (/^(bye|goodbye|see you|good night)$/.test(q)) return 'Take care! I’ll be here whenever you want to chat.';
  if (/^(who are you|what can you do)$/.test(q)) return 'I’m SpaceMind, an AI assistant focused on space and astronomy. I can help with research, explain ideas, or just have a normal conversation.';
  return null;
}
const ASTRONOMY_TERMS = /\b(?:sun|solar system|moon|earth|mercury|venus|mars|jupiter|saturn|uranus|neptune|pluto|planet|exoplanet|star|stars|galaxy|galaxies|milky way|nebula|black hole|white dwarf|neutron star|pulsar|supernova|asteroid|comet|meteor|meteorite|orbit|eclipse|gravity|cosmology|astronomy|astrophysics|universe|telescope|nasa|jwst|webb telescope|hubble|spacecraft|space station|rocket|constellation|dark matter|dark energy)\b/i;
const COMPUTATION_REQUEST = /\b(?:calculate|compute|hohmann|delta-?v)\b|\d(?:\.\d+)?\s*(?:km\^?3?\/s\^?2?|km\/s|m\/s|km|au|kg|minutes?|hours?)\b/i;
export function isDirectAstronomyQuestion(question) {
  if (explicitAsteroidRequest(question) || COMPUTATION_REQUEST.test(question)) return false;
  return ASTRONOMY_TERMS.test(question) || /^\s*(?:what|who|where|when|why|how)\b.{0,80}\b(?:planet|star|sun|moon|galaxy|universe|black hole|nebula|comet|asteroid)\b/i.test(question);
}
