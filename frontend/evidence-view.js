// Display logic for evidence: labels, supporting-passage links, coverage summary, claim labels.
// Kept DOM-free so it can be unit-tested. Exposes window.SpaceMindEvidence.
(() => {
  const safe = (value) => {
    try {
      const u = new URL(value);
      return ['https:', 'http:'].includes(u.protocol) ? u.href : '';
    } catch {
      return '';
    }
  };
  const count = (n, word) => `${n} ${word}`;
  function sourceLabel(c) {
    return (
      c.evidence_label ||
      (String(c.origin || '').includes('abstract') ? 'Abstract only' : '')
    );
  }
  // Each passage: the exact quote the checker accepted, an optional page (uploaded PDFs only),
  // and a link that opens the source at the passage when the browser supports text fragments.
  function passages(c) {
    const list =
      Array.isArray(c.supporting_passages) && c.supporting_passages.length
        ? c.supporting_passages
        : (c.supporting_quotes || []).map((quote) => ({ quote }));
    return list
      .filter((p) => p && typeof p.quote === 'string' && p.quote.trim())
      .map((p) => {
        const fragment = safe(p.text_fragment_url),
          href = fragment || safe(p.url);
        return {
          quote: p.quote,
          page: Number.isInteger(p.page) ? p.page : null,
          href,
          linkLabel: !href
            ? ''
            : fragment
              ? 'Open at passage ↗'
              : 'Open source ↗',
        };
      });
  }
  function evidenceSummary(s) {
    if (!s || typeof s !== 'object' || !Number.isFinite(s.documents)) return '';
    const k = s.by_kind || {},
      parts = [];
    if (s.full_text_documents)
      parts.push(count(s.full_text_documents, 'with full text'));
    if (s.abstract_only_documents)
      parts.push(count(s.abstract_only_documents, 'abstract only'));
    if (k.web) parts.push(count(k.web, k.web === 1 ? 'web page' : 'web pages'));
    let text = `${s.documents} ${s.documents === 1 ? 'document' : 'documents'}${parts.length ? ': ' + parts.join(', ') : ''}.`;
    if (Array.isArray(s.uncovered_terms) && s.uncovered_terms.length)
      text += ` Not found in the evidence: ${s.uncovered_terms.slice(0, 4).join(', ')}.`;
    return text;
  }
  function claimLabel(check) {
    if (check.status === 'partial')
      return check.support_basis === 'numeric_guard'
        ? 'Partially supported (a number is missing from the excerpt)'
        : 'Partially supported';
    return (
      {
        supported: 'Supported by excerpt',
        unsupported: 'Unsupported',
        unverified: 'Not verified',
      }[check.status] || 'Not verified'
    );
  }
  function catalogueLabel(check) {
    const c = check.catalogue_check;
    if (
      !c ||
      !['agrees', 'tension', 'not comparable'].includes(c.label) ||
      !Number.isFinite(Date.parse(c.retrieved_at))
    )
      return null;
    const href = safe(c.url);
    if (!href || new URL(href).hostname !== 'exoplanetarchive.ipac.caltech.edu')
      return null;
    return {
      href,
      text: `${c.catalogue}: ${c.label}${Number.isFinite(c.sigma) ? ` (${c.sigma.toFixed(2)} σ)` : ''} · retrieved ${c.retrieved_at}. ${c.reason || ''}`,
    };
  }

  // Readable plain-text rendering of common TeX, so answers never show raw \( \) or $ $
  // delimiters. This is a fallback, not a typesetter: fractions become a/b, roots become
  // √(…), and anything unfamiliar is shown as plain text. It returns text only (no HTML),
  // and the caller must still escape it.
  const GREEK = {
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
    zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
    lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ',
    tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ',
    omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ',
    Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  };
  const SYMBOLS = {
    times: '×', cdot: '·', approx: '≈', neq: '≠', ne: '≠', leq: '≤', le: '≤',
    geq: '≥', ge: '≥', pm: '±', mp: '∓', propto: '∝', infty: '∞', to: '→',
    rightarrow: '→', leftarrow: '←', sim: '∼', odot: '⊙', oplus: '⊕',
    circ: '∘', degree: '°', ldots: '…', dots: '…', cdots: '…', partial: '∂',
    nabla: '∇', int: '∫', sum: '∑', prod: '∏', in: '∈', ll: '≪', gg: '≫',
    hbar: 'ℏ', ell: 'ℓ', equiv: '≡', cong: '≅', div: '÷', AA: 'Å',
  };
  const WRAPPERS = new Set([
    'text', 'textrm', 'textbf', 'textit', 'mathrm', 'mathbf', 'mathit',
    'mathcal', 'mathbb', 'operatorname', 'boldsymbol', 'vec', 'hat', 'bar',
    'overline', 'underline', 'tilde',
  ]);
  const SKIP = new Set([
    'left', 'right', 'big', 'Big', 'bigg', 'Bigg', 'displaystyle', 'limits',
    'nolimits',
  ]);
  const SUP = {
    0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸',
    9: '⁹', '+': '⁺', '-': '⁻', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾',
    n: 'ⁿ', i: 'ⁱ',
  };
  const SUB = {
    0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈',
    9: '₉', '+': '₊', '-': '₋', '−': '₋', '=': '₌', '(': '₍', ')': '₎',
  };
  // s[i] is "{": return [inner text, index after the matching "}"].
  function group(s, i) {
    let depth = 0;
    for (let j = i; j < s.length; j++) {
      if (s[j] === '\\') {
        j++;
        continue;
      }
      if (s[j] === '{') depth++;
      else if (s[j] === '}' && --depth === 0)
        return [s.slice(i + 1, j), j + 1];
    }
    return [s.slice(i + 1), s.length];
  }
  // Next TeX argument: a braced group, a control word, or a single character.
  function arg(s, i) {
    while (s[i] === ' ') i++;
    if (i >= s.length) return ['', i];
    if (s[i] === '{') return group(s, i);
    if (s[i] === '\\') {
      const m = /^\\([A-Za-z]+|.)/.exec(s.slice(i));
      return m ? [m[0], i + m[0].length] : ['', i + 1];
    }
    return [s[i], i + 1];
  }
  const wrap = (x) => (/^[^\s()+\-*/=<>±×·,]+$/.test(x) ? x : `(${x})`);
  function script(text, map, mark) {
    const t = text.trim();
    if (!t) return '';
    if (t === '∘') return '°';
    const chars = [...t];
    if (chars.every((c) => map[c])) return chars.map((c) => map[c]).join('');
    return /^[A-Za-z0-9]+$/.test(t) ? mark + t : `${mark}(${t})`;
  }
  function tex(s) {
    let out = '';
    let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === '\\') {
        const m = /^\\([A-Za-z]+)/.exec(s.slice(i));
        if (!m) {
          const n = s[i + 1];
          if (n === '\\' || n === ',' || n === ';' || n === ':' || n === ' ')
            out += ' ';
          else if (n && '{}%$&#_'.includes(n)) out += n;
          i += 2;
          continue;
        }
        const name = m[1];
        i += m[0].length;
        if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
          const [a, j] = arg(s, i);
          const [b, k] = arg(s, j);
          i = k;
          out += wrap(tex(a).trim()) + '/' + wrap(tex(b).trim());
        } else if (name === 'sqrt') {
          let root = '';
          if (s[i] === '[') {
            const end = s.indexOf(']', i);
            if (end > i) {
              root = tex(s.slice(i + 1, end));
              i = end + 1;
            }
          }
          const [a, j] = arg(s, i);
          i = j;
          out += root + '√' + wrap(tex(a).trim());
        } else if (name === 'begin' || name === 'end') {
          i = arg(s, i)[1];
        } else if (WRAPPERS.has(name)) {
          const [a, j] = arg(s, i);
          i = j;
          out += tex(a);
        } else if (SKIP.has(name)) {
          if (s[i] === '.') i++;
        } else if (name === 'quad' || name === 'qquad') out += ' ';
        else if (GREEK[name]) out += GREEK[name];
        else if (SYMBOLS[name]) out += SYMBOLS[name];
        else out += name;
        continue;
      }
      if (c === '^' || c === '_') {
        const [a, j] = arg(s, i + 1);
        i = j;
        out += c === '^' ? script(tex(a), SUP, '^') : script(tex(a), SUB, '_');
        continue;
      }
      if (c === '{') {
        const [a, j] = group(s, i);
        i = j;
        out += tex(a);
        continue;
      }
      if (c === '}') {
        i++;
        continue;
      }
      if (c === '~' || c === '&') {
        out += ' ';
        i++;
        continue;
      }
      out += c;
      i++;
    }
    return out;
  }
  // Converts \( … \), \[ … \], $$ … $$ and conservative $ … $ spans. A single-dollar span
  // is converted only when it looks like math (a TeX command, ^, _, braces or one short
  // identifier) and is not followed by a digit or word character, so "$5 and $10" is kept.
  function mathText(text) {
    const original = String(text ?? '');
    if (!/[\\$]/.test(original)) return original;
    try {
      return original
        .replace(/\$\$([\s\S]+?)\$\$/g, (_, m) => '\n' + tex(m).trim() + '\n')
        .replace(/\\\[([\s\S]+?)\\\]/g, (_, m) => '\n' + tex(m).trim() + '\n')
        .replace(/\\\(([\s\S]+?)\\\)/g, (_, m) => tex(m).trim())
        .replace(
          /(^|[^\\$\w])\$(?=\S)([^$\n]+?)\$(?![\d$\w])/g,
          (whole, pre, m) =>
            /\s$/.test(m) ||
            !(/[\\^_{}]/.test(m) || /^[A-Za-z][A-Za-z0-9]?$/.test(m))
              ? whole
              : pre + tex(m).trim(),
        );
    } catch {
      return original;
    }
  }

  window.SpaceMindEvidence = {
    catalogueLabel,
    sourceLabel,
    passages,
    evidenceSummary,
    claimLabel,
    mathText,
  };
})();
