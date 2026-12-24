# Supabase deployment

Existing project: **Spacemind**, reference `aqblctjucyxqjmylojgc`.
The workspace and paper migrations and three Edge Functions were installed in this project during this update. No project or paid plan was created. Frontend deployment and provider secret configuration still need completion.

## 1. Configure Auth

The web client restores a saved Supabase session first. A new visitor starts a private guest workspace if the project already permits anonymous sign-ins. The data is stored on the server under that identity. Clearing site data can remove access to guest work. Keep account-level quotas and row-level security in place.

If Supabase reports that guest access is disabled, the startup screen offers Google sign-in. The client checks provider availability before redirecting. An outage or rejected callback must not silently create a new identity. The current guest-first interface has no email registration or Apple sign-in form.

For an authorized test project, use the exact frontend origin with a trailing slash for the return URL. Google redirects to the project's Supabase Auth callback. The app completes the PKCE exchange in the browser that started it, removes callback parameters and displays only known error codes. Sign out from Settings on a signed-in device. Never put provider secrets in the browser.

Run `node --test tests/supabase/session-startup.test.mjs` to check guest startup, session reuse and OAuth callbacks with the bundled SDK and mocked responses. Live provider settings remain a separate check. See the [Supabase Google guide](https://supabase.com/docs/guides/auth/social-login/auth-google) and [redirect URL guide](https://supabase.com/docs/guides/auth/redirect-urls).

## 2. Add backend secrets

In Project Settings / Edge Functions / Secrets, add:

| Secret | Purpose |
| --- | --- |
| `GROQ_API_KEY` | Required for generated answers; this is Groq, not xAI Grok |
| `GROQ_MODEL` | Optional; default `openai/gpt-oss-120b` |
| `TAVILY_API_KEY` | Live web research |
| `SEMANTIC_SCHOLAR_API_KEY` | Optional additional paper abstracts |
| `ALLOWED_ORIGINS` | Additional exact frontend origins, comma separated, without paths; e.g. `https://your-app.vercel.app,http://localhost:3000`. The production origin `https://spacemind-frontend.vercel.app` is included in the shared CORS configuration. |
| `PAPER_IMPORT_TOKEN` | Random operator-only token, at least 32 characters, for corpus imports |

Create an import token locally with `python -c "import secrets; print(secrets.token_urlsafe(48))"` and keep it in your local environment and Supabase secrets. Never commit it. Supabase provides its URL, anon key and service-role key inside hosted functions automatically. Do not put service-role, Groq, Tavily, Semantic Scholar or import credentials in frontend variables.

`supabase/functions/.env.example` contains names only. If using CLI secret upload, copy it to the ignored `.env` file, populate privately, and run `supabase secrets set --env-file supabase/functions/.env` after linking the project.

The connected GitHub repository did not contain usable provider keys. Existing Render secrets do not migrate automatically. GitHub Actions secrets also are not runtime Supabase secrets.

## 3. Build your existing Vercel frontend

Set these Vercel environment variables:

- `SUPABASE_URL=https://aqblctjucyxqjmylojgc.supabase.co`
- `SUPABASE_PUBLISHABLE_KEY`: copy the publishable key from Supabase Project Settings / API Keys.

Use repo root as Root Directory, Other framework, `npm run build`, output `dist`. Redeploy after changing either variable. The build rejects secret/service-role keys. The public key is intentionally included in the bundle; authorization comes from Auth and RLS.

Keep any existing deployment access protection until you are ready to publish. App account authentication is separate from Vercel deployment protection.

## 4. Import the existing paper corpus

The existing Chroma vectors use a different embedding model. They must not be copied into the new vector column. This importer reads Chroma text read-only, splits it into bounded chunks, and requests new normalized `gte-small` embeddings from Supabase.

```bash
python scripts/import_supabase_papers.py --dry-run
# Export SUPABASE_URL and PAPER_IMPORT_TOKEN privately, then:
python scripts/import_supabase_papers.py --limit 5
python scripts/import_supabase_papers.py
```

The repository corpus produces about 3,932 unique chunks. Imports consume Edge Function/inference resources and can be rerun; unchanged chunks are skipped. The supplied importer does not delete old corpus entries. Review your project usage limits before importing everything. Web research and Semantic Scholar can work before import; Papers mode otherwise has no local evidence. Paper import is manual, not an artificial keep-awake job. The original weekly re-ingestion workflow updates Chroma only; rerun this import to sync new text.

## 5. Future backend deployment

Install the official Supabase CLI and inspect `supabase --help` for your version. Authenticate, link the existing project, and deploy from repo root:

```bash
supabase login
supabase link --project-ref aqblctjucyxqjmylojgc
supabase db push
supabase functions deploy research
supabase functions deploy account
supabase functions deploy embed-paper
```

Research and account functions require a user JWT and independently validate the user through Auth. `embed-paper` deliberately disables gateway JWT verification because it checks the separate operator token in its handler. It fails closed if the token is not configured. Never change it to accept arbitrary unauthenticated imports.

## Hosting limitations

Supabase Free projects can pause after one week of inactivity. Edge Functions can have cold starts and execution limits. This removes dependency on Render's sleeping Python process; it is not a guarantee of permanently warm or unlimited hosting. No paid upgrade or keepalive automation is included.

After configuring secrets, test session restoration, guest access or configured Google sign-in, two users' isolated chat histories, a cited Web answer, paper import/search, settings, password reset and deletion. Automated tests use synthetic provider responses and do not verify the validity of your private provider keys.

## Tier 1 evidence pipeline

Apply the `trustworthy_retrieval` migration before deploying the updated `research`
and `embed-paper` functions. Research preserves JWT and conversation ownership
checks. No new public write privileges are introduced.

Optional Edge Function secrets: `COHERE_API_KEY` and `COHERE_RERANK_MODEL`
(default `rerank-v3.5`). Without Cohere, the existing Groq model performs a separate
relevance-ranking pass. Claim checking is another bounded Groq call. Both can
increase latency and provider usage; failed checks are visible and lower confidence.

Collect the hosted corpus (standard-library Python, no Chroma build required):

```bash
python scripts/collect_hosted_corpus.py --per-source 15
python scripts/import_supabase_papers.py --jsonl data/processed/hosted-corpus.jsonl --dry-run
python scripts/import_supabase_papers.py --jsonl data/processed/hosted-corpus.jsonl
```

The importer uses the existing operator-only `PAPER_IMPORT_TOKEN`; keep it out of
the browser and Git. Fresh additions are labelled abstracts. Existing PDF chunks
remain full-text excerpts. Metadata is fetched from archive APIs, not inferred.
The collection manifest reports incomplete source fetches and exits unsuccessfully
if any required source fails. Repeated imports keep stable IDs and refresh metadata.

Streaming clients send `Accept: text/event-stream` and `stream: true` with the
normal authenticated request. Events are `status`, `sources`, `delta`, `done`, and
`error`. Only `done` means the answer passed through verification and was saved;
check its `confident`, warnings and claim statuses. JSON clients remain supported.
