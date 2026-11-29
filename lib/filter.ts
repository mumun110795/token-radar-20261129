// The radar's filter stage: the snapshot's 758 protocols in, two lists out.
//
// A protocol belongs on a token-launch radar only when it records no token of its own and is not
// somebody else's product: a wrapped, staked, liquid or receipt wrapper of a protocol whose token
// already trades is not waiting for a launch, it is the launch's echo. The snapshot carries no
// parent field and no token flag, so both halves of that test are derived here from the fields it
// does carry: the three token fields, the category, the name's words and prefixes, and the shape of
// other protocols' names.
//
// Every protocol is tested against every exclusion signal, in a fixed priority order. The first
// signal that fires names the row's one reason code; the rest are kept on the row so a reviewer can
// see how close the call was. A kept row is graded instead: confirmed when the house's own watchlist
// already holds it, likely when nothing about it raises a question, and needs-check when a weak
// signal fires (a suggestive word, a stray version suffix, a category the house is wary of, or a
// token-bearing name buried inside its own). Weak signals never exclude; they only ask for eyes.

import type { Snapshot, SnapshotProtocol } from './model.ts';

/** The one reason a protocol was excluded: the strongest signal that fired on it. */
export type ReasonCode =
  | 'HAS_TOKEN_GECKO'
  | 'HAS_TOKEN_SYMBOL'
  | 'HAS_TOKEN_MCAP'
  | 'PRODUCT_CATEGORY'
  | 'PRODUCT_EXCHANGE'
  | 'PRODUCT_NAME_KEYWORD'
  | 'PRODUCT_OF_PARENT'
  | 'VERSION_OF_PARENT';

/** How sure the filter is that a kept protocol is a genuine pre-token candidate. */
export type Confidence = 'confirmed' | 'likely' | 'needs-check';

/** One signal that fired on a protocol, with the evidence in words. */
export interface FiredSignal {
  code: string;
  detail: string;
}

/** A protocol the filter keeps, with its confidence and any weak signals that fired. */
export interface KeptRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  listed_at: string | null;
  confidence: Confidence;
  weak_signals: FiredSignal[];
}

/** A protocol the filter excludes: its primary reason, the token fields as recorded, and every exclusion signal that fired. */
export interface ExcludedRow {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  gecko_id: string | null;
  symbol: string | null;
  mcap_usd: number | null;
  reason: ReasonCode;
  detail: string;
  signals: FiredSignal[];
}

/** The filter stage's whole result. */
export interface FilterResult {
  kept: KeptRow[];
  excluded: ExcludedRow[];
}

/** The reason codes in the priority order the signals are tested. */
export const REASON_ORDER: ReasonCode[] = [
  'HAS_TOKEN_GECKO',
  'HAS_TOKEN_SYMBOL',
  'HAS_TOKEN_MCAP',
  'PRODUCT_CATEGORY',
  'PRODUCT_EXCHANGE',
  'PRODUCT_NAME_KEYWORD',
  'PRODUCT_OF_PARENT',
  'VERSION_OF_PARENT',
];

/** Categories that are a product of another protocol by construction, whatever the name says. */
const PRODUCT_CATEGORIES: ReadonlySet<string> = new Set(['Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'Canonical Bridge']);

/** Exchanges whose branded staking and wrapped products fill the snapshot's top ranks. */
const EXCHANGE_PREFIXES: readonly string[] = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/** Whole words in a name that mark it as a wrapper or receipt of somebody else's asset. */
const PRODUCT_WORDS: ReadonlySet<string> = new Set(['wrapped', 'staked', 'staking', 'receipt']);

/** A name ending in a release marker: a space, then V2, v1.5, 2.0 and the like. */
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Whether a protocol records a token at all: any of the three token fields set. */
export function recordsToken(p: SnapshotProtocol): boolean {
  return p.gecko_id !== null || p.symbol !== null || p.mcap_usd !== null;
}

/** A name in the shape the parent tests compare: lowercased, trimmed, single-spaced. */
function normalizeName(name: string): string {
  return name.toLowerCase().trim().replace(/\s+/g, ' ');
}

/** A name's whole words: the runs of letters and digits, lowercased. */
function nameWords(name: string): string[] {
  return name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 0);
}

/** Whether a character of a normalized name is a word character (a letter or a digit). */
function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[a-z0-9]/.test(ch);
}

/** The token signal, strongest first: a CoinGecko id outranks a bare symbol, which outranks a lone market cap. */
function tokenSignal(p: SnapshotProtocol): FiredSignal | null {
  if (p.gecko_id !== null) return { code: 'HAS_TOKEN_GECKO', detail: `gecko_id "${p.gecko_id}" is recorded` };
  if (p.symbol !== null) return { code: 'HAS_TOKEN_SYMBOL', detail: `symbol "${p.symbol}" is recorded, with no gecko_id` };
  if (p.mcap_usd !== null) return { code: 'HAS_TOKEN_MCAP', detail: `mcap_usd ${p.mcap_usd} is recorded, with no gecko_id or symbol` };
  return null;
}

/** The category signal: a product category is a wrapper by construction. */
function categorySignal(p: SnapshotProtocol): FiredSignal | null {
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) {
    return { code: 'PRODUCT_CATEGORY', detail: `category "${p.category}" is a product category` };
  }
  return null;
}

/** The exchange signal: a name that opens with an exchange's name is that exchange's product. */
function exchangeSignal(p: SnapshotProtocol): FiredSignal | null {
  const norm = normalizeName(p.name);
  for (const exchange of EXCHANGE_PREFIXES) {
    const prefix = exchange.toLowerCase();
    if (norm.startsWith(prefix) && !isWordChar(norm[prefix.length])) {
      return { code: 'PRODUCT_EXCHANGE', detail: `name begins with the exchange name "${exchange}"` };
    }
  }
  return null;
}

/** The keyword signal: a whole word in the name that marks a wrapper or receipt product. */
function keywordSignal(p: SnapshotProtocol): FiredSignal | null {
  for (const word of nameWords(p.name)) {
    if (PRODUCT_WORDS.has(word)) return { code: 'PRODUCT_NAME_KEYWORD', detail: `name carries the whole word "${word}"` };
  }
  return null;
}

/**
 * The protocols that could be a derived parent: the token-bearing ones, longest name first so the
 * most specific match wins, slug order breaking ties so the choice never depends on input order.
 */
function parentCandidates(protocols: SnapshotProtocol[]): { norm: string; protocol: SnapshotProtocol }[] {
  return protocols
    .filter((p) => recordsToken(p))
    .map((p) => ({ norm: normalizeName(p.name), protocol: p }))
    .filter((c) => c.norm.length > 0)
    .sort((a, b) => b.norm.length - a.norm.length || (a.protocol.slug < b.protocol.slug ? -1 : 1));
}

/**
 * The derived-parent signal: the snapshot names no parent, so a parent is derived from names alone.
 * A protocol whose name opens with a token-bearing protocol's name, ending at a word boundary, is
 * that protocol's product: "Aave V3" opens with "Aave", and the space is the boundary.
 */
function derivedParentSignal(p: SnapshotProtocol, parents: { norm: string; protocol: SnapshotProtocol }[]): FiredSignal | null {
  const norm = normalizeName(p.name);
  for (const parent of parents) {
    if (parent.protocol.slug === p.slug) continue;
    if (norm.startsWith(parent.norm) && norm.length > parent.norm.length && !isWordChar(norm[parent.norm.length])) {
      return {
        code: 'PRODUCT_OF_PARENT',
        detail: `name opens with "${parent.protocol.name}" (${parent.protocol.slug}), which records a token`,
      };
    }
  }
  return null;
}

/** The snapshot's protocols by normalized name, for the version test's base lookup. */
function byNormalizedName(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  const map = new Map<string, SnapshotProtocol>();
  for (const p of [...protocols].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))) {
    const norm = normalizeName(p.name);
    if (!map.has(norm)) map.set(norm, p);
  }
  return map;
}

/**
 * The version signal: a name ending in a release marker whose base is another protocol in the
 * snapshot is that protocol's later pool, not a launch candidate of its own.
 */
function versionSignal(p: SnapshotProtocol, byName: Map<string, SnapshotProtocol>): FiredSignal | null {
  const match = VERSION_SUFFIX.exec(p.name);
  if (match === null) return null;
  const base = p.name.slice(0, p.name.length - match[0].length);
  const other = byName.get(normalizeName(base));
  if (other === undefined || other.slug === p.slug) return null;
  return {
    code: 'VERSION_OF_PARENT',
    detail: `name is "${base}" plus the version marker "${match[0].trim()}", and "${other.name}" (${other.slug}) is in the snapshot`,
  };
}

/**
 * The weak signals on a kept protocol: each one is a reason to look, never a reason to exclude.
 * A "liquid" word that is not a product category, a version suffix no snapshot protocol answers
 * to, a Bridge or CEX category, or a token-bearing name sitting inside this one away from its
 * start, where the derived-parent test cannot reach it.
 */
function weakSignals(p: SnapshotProtocol, parents: { norm: string; protocol: SnapshotProtocol }[]): FiredSignal[] {
  const out: FiredSignal[] = [];
  if (nameWords(p.name).includes('liquid')) {
    out.push({ code: 'WEAK_LIQUID_WORD', detail: 'name carries the whole word "liquid" but no product category' });
  }
  const version = VERSION_SUFFIX.exec(p.name);
  if (version !== null) {
    out.push({ code: 'WEAK_VERSION_SUFFIX', detail: `name ends in the version marker "${version[0].trim()}", but no protocol carries the base name` });
  }
  if (p.category === 'Bridge') out.push({ code: 'WEAK_CATEGORY_BRIDGE', detail: 'category "Bridge" is one the house keeps off its watchlist' });
  if (p.category === 'CEX') out.push({ code: 'WEAK_CATEGORY_CEX', detail: 'category "CEX" is one the house keeps off its watchlist' });
  const norm = normalizeName(p.name);
  for (const parent of parents) {
    if (parent.protocol.slug === p.slug) continue;
    const at = norm.indexOf(parent.norm);
    if (at > 0 && !isWordChar(norm[at - 1]) && !isWordChar(norm[at + parent.norm.length])) {
      out.push({
        code: 'WEAK_PARENT_NAME_INSIDE',
        detail: `name contains "${parent.protocol.name}" (${parent.protocol.slug}), which records a token, away from its start`,
      });
      break;
    }
  }
  return out;
}

/** One protocol's exclusion signals, every one that fires, in priority order. */
function exclusionSignals(
  p: SnapshotProtocol,
  parents: { norm: string; protocol: SnapshotProtocol }[],
  byName: Map<string, SnapshotProtocol>,
): FiredSignal[] {
  const fired: (FiredSignal | null)[] = [
    tokenSignal(p),
    categorySignal(p),
    exchangeSignal(p),
    keywordSignal(p),
    derivedParentSignal(p, parents),
    versionSignal(p, byName),
  ];
  return fired.filter((s): s is FiredSignal => s !== null);
}

/**
 * The filter stage itself: every protocol of the snapshot is kept with a confidence or excluded
 * with a reason. Kept rows are ordered as the snapshot orders them (slug ascending), excluded rows
 * likewise, so the stage's output never depends on anything but the sealed bytes.
 */
export function runFilter(snapshot: Snapshot): FilterResult {
  const parents = parentCandidates(snapshot.protocols);
  const byName = byNormalizedName(snapshot.protocols);
  const watchlist = new Set(snapshot.watchlist);
  const kept: KeptRow[] = [];
  const excluded: ExcludedRow[] = [];
  for (const p of snapshot.protocols) {
    const signals = exclusionSignals(p, parents, byName);
    if (signals.length > 0) {
      const first = signals[0]!;
      excluded.push({
        slug: p.slug,
        name: p.name,
        category: p.category,
        tvl_usd: p.tvl_usd,
        gecko_id: p.gecko_id,
        symbol: p.symbol,
        mcap_usd: p.mcap_usd,
        reason: first.code as ReasonCode,
        detail: first.detail,
        signals,
      });
      continue;
    }
    const weak = weakSignals(p, parents);
    const confidence: Confidence = watchlist.has(p.slug) ? 'confirmed' : weak.length > 0 ? 'needs-check' : 'likely';
    kept.push({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      listed_at: p.listed_at,
      confidence,
      weak_signals: weak,
    });
  }
  return { kept, excluded };
}

/** Kept counts by confidence, every level named even when it holds none. */
export function keptByConfidence(result: FilterResult): Record<Confidence, number> {
  const counts: Record<Confidence, number> = { confirmed: 0, likely: 0, 'needs-check': 0 };
  for (const row of result.kept) counts[row.confidence]++;
  return counts;
}

/** Excluded counts by reason code, in priority order, every code named even when it holds none. */
export function excludedByReason(result: FilterResult): { reason: ReasonCode; count: number }[] {
  return REASON_ORDER.map((reason) => ({ reason, count: result.excluded.filter((r) => r.reason === reason).length }));
}

/**
 * Why a filter result is not one the stage may hand on, or null: the stage exists to widen the
 * house's floor, so it must never lose a watchlist protocol, and a radar that keeps almost nothing
 * has filtered the universe away by mistake.
 */
export function filterIssue(result: FilterResult, snapshot: Snapshot): string | null {
  const keptSlugs = new Set(result.kept.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !keptSlugs.has(s));
  if (missing.length > 0) return `the filter lost ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  if (result.kept.length < 100) return `the filter kept only ${result.kept.length} protocols, under the 100 a radar needs`;
  return null;
}

/** One borderline case for the review printout: the row, the call the filter made, and its evidence. */
export interface BorderlineCase {
  side: 'kept' | 'excluded';
  slug: string;
  name: string;
  tvl_usd: number;
  call: string;
  evidence: string[];
}

const byTvlThenSlug = (a: { tvl_usd: number; slug: string }, b: { tvl_usd: number; slug: string }): number =>
  b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);

/**
 * The borderline cases a reviewer should see, most significant first within each kind: the kept
 * rows the filter itself flagged needs-check, then the thinnest token exclusions (a bare symbol
 * with no market cap behind it), then the product exclusions a single signal carries alone. Each
 * kind is guaranteed a share of the sample before the next is shown, so a long needs-check list
 * cannot crowd the exclusions out of the review entirely; any share a kind cannot fill is handed
 * back to the kinds before it, in order.
 */
export function borderlineCases(result: FilterResult, limit = 20): BorderlineCase[] {
  const needsCheck: BorderlineCase[] = result.kept
    .filter((r) => r.confidence === 'needs-check')
    .sort(byTvlThenSlug)
    .map((r) => ({
      side: 'kept' as const,
      slug: r.slug,
      name: r.name,
      tvl_usd: r.tvl_usd,
      call: 'kept, needs-check',
      evidence: r.weak_signals.map((s) => `${s.code}: ${s.detail}`),
    }));
  const bareSymbols: BorderlineCase[] = result.excluded
    .filter((r) => r.reason === 'HAS_TOKEN_SYMBOL' && r.mcap_usd === null)
    .sort(byTvlThenSlug)
    .map((r) => ({
      side: 'excluded' as const,
      slug: r.slug,
      name: r.name,
      tvl_usd: r.tvl_usd,
      call: 'excluded, HAS_TOKEN_SYMBOL',
      evidence: r.signals.map((s) => `${s.code}: ${s.detail}`),
    }));
  const singleSignal: BorderlineCase[] = result.excluded
    .filter((r) => r.signals.length === 1 && r.reason !== 'HAS_TOKEN_GECKO' && r.reason !== 'HAS_TOKEN_SYMBOL' && r.reason !== 'HAS_TOKEN_MCAP')
    .sort(byTvlThenSlug)
    .map((r) => ({
      side: 'excluded' as const,
      slug: r.slug,
      name: r.name,
      tvl_usd: r.tvl_usd,
      call: `excluded, ${r.reason}, on one signal alone`,
      evidence: r.signals.map((s) => `${s.code}: ${s.detail}`),
    }));
  const kinds = [needsCheck, bareSymbols, singleSignal];
  const shares = [Math.ceil(limit / 2), Math.ceil(limit / 4), Math.floor(limit / 4)];
  const picked: BorderlineCase[] = [];
  const leftovers: BorderlineCase[][] = kinds.map((kind, i) => {
    picked.push(...kind.slice(0, shares[i]));
    return kind.slice(shares[i]);
  });
  for (const rest of leftovers) {
    if (picked.length >= limit) break;
    picked.push(...rest.slice(0, limit - picked.length));
  }
  return picked.slice(0, limit);
}
