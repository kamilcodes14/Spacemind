// Local proposals are independent of the quoted evidence. Keep them available
// without sharing PDF contents or relying on an AI model.
const compact = (text) => text.trim().replace(/\s+/g, ' ');
const stop = new Set(
  'a an the are about how can do does should could what that with work future further research limited study their were this among using whether when under from across than longer remain remains unclear open questions into effect effects affect affects test investigate compare measure quantify examine impact results different beyond scope single explore unknown unresolved'.split(
    ' ',
  ),
);
export function keywords(text) {
  const words = (
    text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}-]*/gu) || []
  ).filter((w) => w.length >= 3 && !stop.has(w));
  return [...new Set(words)].slice(0, 6).join(' ').slice(0, 150);
}

export function studyProposal(description, context = '') {
  const text = compact(description);
  const aboutTransit = /\b(?:transits?|exoplanets?|light curves?)\b/i.test(
    context + ' ' + text,
  );
  const propose = (question, design, control, analysis, terms) => ({
    question,
    design,
    control,
    analysis,
    terms,
  });
  if(/Large Magellanic Cloud/i.test(context)&&/Galactic potential|spherical halo/i.test(text)&&/proper motion|tail|stream/i.test(text))return propose(
    'Does adding a moving Large Magellanic Cloud improve predictions for the tidal tail beyond the original fit?',
    'Fit a baseline Galactic potential and an alternative including the moving perturber to identical training segments. Reserve separate sky segments for validation.',
    'Use the same membership model, Gaia covariance matrices and selection function. Test whether changing halo shape alone explains the residuals.',
    'Compare held-out sky-track and proper-motion residuals with predictive uncertainties. Seek an independent radial-velocity test.',
    'tidal tails Galactic potential Large Magellanic Cloud',
  );
  if(/stellar streams?|tidal tails?|globular cluster|GD-1/i.test(context+' '+text)&&/less certain|tentative|foreground|proper motions/i.test(text))return propose(
    'Does the candidate structure remain distinct after modelling foreground contamination?',
    'Fit a stream track using only the high-confidence segment. Predict positions and proper motions in a held-out segment using Gaia astrometric covariances.',
    'Use equal-area offset fields matched for extinction, magnitude and survey completeness. Repeat with alternative proper-motion cuts.',
    'Estimate excess counts with a block bootstrap. Test candidate membership with independent radial velocities before claiming a detection.',
    'Gaia tidal tails foreground contamination radial velocities');
  const inject =
    'Inject identical transit signals into paired light curves. Keep depth, noise and the detection threshold fixed.';
  const compare =
    'Compare recovery rates with paired bootstrap intervals. Report false positives on signal-free controls.';
  if (
    aboutTransit &&
    /starspots?|stellar activity|stellar variability/i.test(text)
  )
    return propose(
      'How does stellar activity change the recovery of shallow transits?',
      'Inject shallow transits into light curves spanning a range of spot coverage and rotation periods.',
      'Pair each spotted star with a quiet simulation using the same transit, cadence and noise.',
      'Measure recovery and false alarms by activity level. Bootstrap across stars for uncertainty.',
      'starspots transit detection',
    );
  if (
    aboutTransit &&
    /missing nights|data gaps|gaps in (?:the )?(?:sampling|observations)|duty cycle/i.test(
      text,
    )
  )
    return propose(
      'How does losing whole nights change the false-positive rate in a transit search?',
      'Mask random nights and consecutive nights in otherwise identical noise-only curves. Run the same period search.',
      'Keep an unmasked set and a second set with the same number of individually missing samples.',
      'Compare false detections per 100 curves with binomial intervals. Check for peaks at daily aliases.',
      'transit surveys window function',
    );
  if (aboutTransit && /orbital periods?|long-period/i.test(text)) {
    const bound = text.match(
      /(?:longer than|above|beyond|exceeding) [\w.]+ (?:days?|hours?|years?)/i,
    )?.[0];
    return propose(
      'How often can a transit search recover orbital periods ' +
        (bound || 'outside the tested range') +
        '?',
      'Simulate a grid of orbital periods, randomize transit phase and run the original search over a fixed observing window.',
      'Use shorter periods as a baseline. Match depth, cadence and noise, then repeat with a longer observing window.',
      'Plot recovery against period with confidence intervals. Separate missed events from incorrect period estimates.',
      'long period transit completeness',
    );
  }
  if (aboutTransit && /cadence|sampling interval|sampling rate/i.test(text))
    return propose(
      'How does observing cadence change the recovery of shallow transits?',
      'Resample a common set of high-resolution light curves at three cadences bracketing the original interval.',
      inject,
      compare,
      'transit detection cadence',
    );
  const core = text
    .replace(
      /^(?:future work|further research|future studies) (?:could|should|will|must|may) (?:investigate|explore|test|measure|quantify|examine|compare|study) /i,
      '',
    )
    .replace(/^(?:it )?remains? (?:unclear|unknown) /i, '')
    .replace(/^open questions? remain (?:about|regarding) /i, '')
    .replace(
      /^(?:the |our |this )?(?:analysis|study|sample|survey|experiment|results?) (?:is|was|were|are) limited by /i,
      '',
    )
    .replace(/[.!?]+$/, '');
  const focus =
    core.length > 170 ? core.slice(0, 166).replace(/\s+\S*$/, '') + '…' : core;
  const q = /^(?:how|why|what|which|when|where|can|do|does|is|are)\b/i.test(
    focus,
  )
    ? focus[0].toUpperCase() + focus.slice(1) + '?'
    : 'What changes when a follow-up study directly tests “' + focus + '”?';
  const terms = keywords(core) || keywords(context);
  if (/uncertaint|measurement error|calibrat|precision|bias/i.test(text))
    return propose(
      q,
      'Repeat measurements on a stratified sample using two independent instruments or methods.',
      'Use a reference measurement for each item. Blind operators to earlier estimates.',
      'Estimate bias and limits of agreement within each stratum. Propagate measurement error into the main result.',
      terms,
    );
  if (
    /long.term|season|year|winter|summer|night|evolution|over time/i.test(text)
  )
    return propose(
      q,
      'Collect repeated observations of the same units across the requested time periods using a fixed protocol.',
      'Use the original observation window as the baseline. Match conditions and document missing observations.',
      'Estimate within-unit changes with a repeated-measures model and report intervals by period.',
      terms,
    );
  if (
    /sample|region|climate|site|population|generaliz|applies|cohort/i.test(text)
  )
    return propose(
      q,
      'Repeat the analysis in an independent sample spanning the conditions named in the passage.',
      'Match the original sample on key covariates and keep inclusion criteria and measurements identical.',
      'Report effect sizes and uncertainty by subgroup. Test whether differences persist after adjustment.',
      terms,
    );
  return propose(
    q,
    'Define a measurable outcome for “' +
      focus +
      '”. Repeat the original protocol under an additional condition chosen to address the quoted gap.',
    'Compare against the original conditions. Keep the measurement procedure fixed and record plausible confounders.',
    'Predefine the smallest meaningful change. Report the difference with confidence intervals and repeat on held-out observations.',
    terms,
  );
}

export function combinePapers(sources) {
  // Title matches alone are not enough to establish paper identity.
  const records = [];
  for (const source of sources) {
    if (source.status !== 'ok') continue;
    for (const paper of source.papers) {
      records.push({
        paper,
        sourceId: source.id,
        doi: (paper.doi || '').trim()
          .replace(/^doi:\s*/i, '')
          .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
          .toLowerCase(),
        arxiv: (paper.arxiv || '').trim()
          .replace(/^arxiv:\s*/i, '')
          .replace(/^https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\//i, '')
          .replace(/\.pdf$/i, '')
          .replace(/v\d+$/i, '')
          .toLowerCase(),
      });
    }
  }

  // Follow strong identifier links, including a record that explicitly
  // supplies both a DOI and an arXiv ID. The catalogue sample is bounded.
  const seen = new Set();
  const papers = [];
  const add = (group) => {
    const row = { ...group[0].paper, links: [] };
    for (const { paper, sourceId, doi, arxiv } of group) {
      if (!row.links.some((l) => l.id === sourceId))
        row.links.push({ id: sourceId, url: paper.url });
      row.excerpt ||= paper.excerpt;
      row.doi ||= doi;
      row.arxiv ||= arxiv;
    }
    papers.push(row);
  };
  for (const record of records) {
    if (seen.has(record)) continue;
    const group = [record];
    seen.add(record);
    for (let i = 0; i < group.length; i++) {
      const current = group[i];
      for (const other of records) {
        if (seen.has(other)) continue;
        if ((current.doi && current.doi === other.doi) ||
            (current.arxiv && current.arxiv === other.arxiv)) {
          group.push(other);
          seen.add(other);
        }
      }
    }
    const dois = new Set(group.map((r) => r.doi).filter(Boolean));
    const arxivs = new Set(group.map((r) => r.arxiv).filter(Boolean));
    // Conflicting identifier chains are ambiguous. Keep every record
    // separate rather than attach an unverified link to a different paper.
    if (dois.size > 1 || arxivs.size > 1) {
      for (const member of group) add([member]);
    } else {
      add(group);
    }
  }
  return papers.sort((a, b) => b.links.length - a.links.length);
}
