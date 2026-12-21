"""Hybrid BM25+Vector fusion and Dynamic Three-Channel Routing (A / M / B).

Implements:
- Reciprocal Rank Fusion (RRF) combining Tantivy BM25 FTS + Dense Vectors
- Dynamic routing separating:
    * Channel A (Direct Relevance: Hybrid raw-text + exact identifier/phrase)
    * Channel M (Framework & Validity Bridge: Review/Textbook synthesis sections + conventions)
    * Channel B (Cross-Domain Inspiration: Contrastive score Sim_method - lambda * Sim_surface
                 with Technique-Aware MMR diversity sampling)
"""

from __future__ import annotations

from collections.abc import Callable
import functools
import math
import sys
from typing import Iterable

from .cards import card_structural_text, classify_text_taxonomy
from .normalization import decontextualize_query, token_set, tokenize_for_fts
from .relevance import Question, is_back_matter


def rrf_fuse(
    ranked_lists: list[tuple[list[str], float]],
    *,
    k_rrf: int = 60,
) -> list[tuple[str, float]]:
    """Weighted Reciprocal Rank Fusion over multiple ranked ID lists."""
    scores: dict[str, float] = {}
    for ids, weight in ranked_lists:
        if weight <= 0:
            continue
        for rank_idx, item_id in enumerate(ids, 1):
            scores[item_id] = scores.get(item_id, 0.0) + weight / (k_rrf + rank_idx)
    return sorted(scores.items(), key=lambda kv: (-kv[1], kv[0]))


@functools.lru_cache(maxsize=50_000)
def _structural_tokens(text: str) -> frozenset[str]:
    # Every question looks at every card of the library, and reading them again takes most of a second.
    return frozenset(map(sys.intern, token_set(text)))


@functools.lru_cache(maxsize=50_000)
def _title_tokens(title: str) -> frozenset[str]:
    # A section without a heading has the name of its file: "0457_Author_2010_Electron-positron_pairs".
    return frozenset(map(sys.intern, tokenize_for_fts(title.replace("_", " ")).split()))


def _jaccard(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    union = len(a | b)
    return len(a & b) / union if union else 0.0


def _idf_weighted_overlap(query_tokens: set[str], doc_tokens: set[str], idf: dict[str, float]) -> float:
    if not query_tokens or not doc_tokens:
        return 0.0
    total_q = sum(idf.get(t, 1.0) for t in query_tokens)
    if total_q <= 0:
        return 0.0
    matched = sum(idf.get(t, 1.0) for t in (query_tokens & doc_tokens))
    return min(1.0, matched / total_q)


def _compute_corpus_idf(token_sets: Iterable[set[str]]) -> dict[str, float]:
    docs = list(token_sets)
    n_docs = max(1, len(docs))
    df: dict[str, int] = {}
    for ts in docs:
        for tok in ts:
            df[tok] = df.get(tok, 0) + 1
    return {tok: math.log(1.0 + n_docs / (1.0 + count)) for tok, count in df.items()}


def mmr_select(
    candidates: list[dict],
    score_key: str,
    limit: int,
    mmr_diversity: float,
    structural_tokens: dict[str, set[str]],
) -> list[dict]:
    """Select top candidates via Technique- and Work-Aware Maximal Marginal Relevance."""
    if limit <= 0 or not candidates:
        return []
    mu = max(0.0, min(1.0, float(mmr_diversity)))
    pool = sorted(candidates, key=lambda c: (-c[score_key], c["card_id"]))
    max_s = max(c[score_key] for c in pool)

    prepared = []
    for c in pool:
        norm_rel = (c[score_key] / max_s) if max_s > 0 else 0.0
        tech_set = set(c.get("techniques") or [])
        prepared.append((c, norm_rel, tech_set, structural_tokens[c["card_id"]]))

    selected: list[tuple[dict, float, set[str], set[str]]] = []
    remaining = list(prepared)

    while remaining and len(selected) < limit:
        if not selected or mu == 0.0:
            best_idx = 0
        else:
            best_idx = 0
            best_mmr = -1e9
            for idx, (cand, norm_rel, c_tech, c_tok) in enumerate(remaining):
                max_red = 0.0
                for sel_cand, _, s_tech, s_tok in selected:
                    same_work = 1.0 if (cand.get("work_id") and cand.get("work_id") == sel_cand.get("work_id")) else 0.0
                    tech_sim = _jaccard(c_tech, s_tech)
                    tok_sim = _jaccard(c_tok, s_tok)
                    # Heavy penalty on identical mathematical technique so Channel B spans distinct tools
                    redundancy = 0.75 * tech_sim + 0.15 * same_work + 0.10 * tok_sim
                    if redundancy > max_red:
                        max_red = redundancy
                mmr_val = (1.0 - mu) * norm_rel - mu * max_red
                if mmr_val > best_mmr:
                    best_mmr = mmr_val
                    best_idx = idx
        selected.append(remaining.pop(best_idx))

    return [item[0] for item in selected]


def score_router_channels(
    *,
    raw_query: str,
    abstract_query: str | None,
    current_domain: str | None,
    lambda_inspire: float,
    mmr_diversity: float,
    slots: tuple[int, int, int],
    channel_a_hits: list[dict],
    cards: list[dict],
    find_in_documents: Callable[[set[str]], dict[str, set[str]]],
    conventions_of: Callable[[str], dict],
    fts_card_ranks: dict[str, int] | None = None,
    vec_card_sims: dict[str, float] | None = None,
    radar_entries: list[dict] | None = None,
    exclude_same_context: bool = False,
) -> dict:
    """Compute Channel M (Framework Bridge) and Channel B (Cross-Domain Inspiration) rankings.

    find_in_documents returns, by document ID, which of the given tokens each document contains.
    """
    slot_a, slot_m, slot_b = slots
    eff_abstract = (abstract_query or "").strip() or decontextualize_query(raw_query)
    inferred_domains = set(classify_text_taxonomy(raw_query)["context_domains"])
    if current_domain and current_domain.strip():
        active_contexts = {current_domain.strip().casefold().replace(" ", "_")}
    else:
        active_contexts = {d for d in inferred_domains if d not in {"pure_mathematics", "general_corpus"}}

    q_raw_tokens = token_set(raw_query)
    q_abs_tokens = token_set(eff_abstract)
    q_combined_tokens = q_raw_tokens | q_abs_tokens

    # Combine L1 method cards and optional eligible L0 radar entries into unified candidate records
    all_candidates: list[dict] = []
    for c in cards:
        all_candidates.append({**c, "_source_tier": "ingested_card"})
    if radar_entries:
        for r in radar_entries:
            if r.get("parse_quality") == "scan_empty":
                continue
            all_candidates.append(
                {
                    **r,
                    "card_id": r["radar_id"],
                    "document_id": None,
                    "work_id": r["radar_id"],
                    "section_id": None,
                    "section_title": r["title"],
                    "anchor_block_ids": [],
                    "_source_tier": "radar_l0",
                }
            )

    struct_tok_map = {
        c["card_id"]: _structural_tokens(card_structural_text(c) + " " + c.get("section_title", ""))
        for c in all_candidates
    }
    # Scores only ask which query tokens a surface text contains, so a paper's full text is
    # looked up once instead of being tokenised again for each of its cards.
    document_tokens = find_in_documents(q_combined_tokens)
    surface_tok_map = {
        c["card_id"]: (
            document_tokens.get(c["document_id"], set()) | _structural_tokens(c.get("section_title", ""))
            if c.get("document_id")
            else token_set(c.get("envelope_excerpt", "") + " " + c.get("section_title", ""))
        )
        for c in all_candidates
    }

    struct_idf = _compute_corpus_idf(struct_tok_map.values())
    surface_idf = _compute_corpus_idf(surface_tok_map.values())

    fts_card_ranks = fts_card_ranks or {}
    vec_card_sims = vec_card_sims or {}

    def has_place(card: dict, question: Question, tokens: set[str]) -> bool:
        if is_back_matter(card.get("section_title", "")):
            return False
        return card["card_id"] in vec_card_sims or question.is_matched_by(tokens)

    framework_question = Question(f"{raw_query} {eff_abstract}", to_titles=True)
    method_question = Question(eff_abstract)

    # 1. Channel M: Framework, Regime Criteria & Caveat Bridge (Reviews & Textbooks)
    m_candidates: list[dict] = []
    for c in all_candidates:
        if c.get("doc_role") not in {"review", "textbook"}:
            continue
        cid = c["card_id"]
        # A paper on the subject has sections that are not, so a card is judged by its own text. The
        # extraction rules write the same phrases into thousands of cards: of those only the title
        # tells the subject, and it counts twice for every card.
        own, title = struct_tok_map[cid], _title_tokens(c.get("section_title", ""))
        if not has_place(c, framework_question, title if c.get("origin_kind") == "heuristic_index" else own):
            continue
        lex_m = 0.3 * sum(_idf_weighted_overlap(q_combined_tokens, tokens, struct_idf) for tokens in (own, title))
        fts_bonus = (1.0 / (10.0 + fts_card_ranks[cid])) if cid in fts_card_ranks else 0.0
        vec_m = max(0.0, vec_card_sims.get(cid, 0.0))
        regime_bonus = 0.12 if c.get("validity_regime") else 0.0
        score_m = (0.5 * vec_m + 0.5 * lex_m + fts_bonus + regime_bonus) if cid in vec_card_sims else (lex_m + fts_bonus + regime_bonus)
        if score_m > 0.02:
            m_candidates.append(
                {
                    **c,
                    "channel": "M",
                    "result_role": "framework_and_validity_bridge",
                    "framework_score": round(score_m, 6),
                }
            )
    channel_m = mmr_select(m_candidates, "framework_score", slot_m, 0.3, struct_tok_map)

    # 2. Channel B: Cross-Domain Inspiration via Contrastive Score + Technique-Aware MMR
    chan_a_works = {h.get("work_id") or h.get("document_id") for h in channel_a_hits[:slot_a]}
    chan_m_ids = {m["card_id"] for m in channel_m}
    lam = max(0.0, min(1.5, float(lambda_inspire)))

    b_candidates: list[dict] = []
    for c in all_candidates:
        cid = c["card_id"]
        if cid in chan_m_ids or (c.get("work_id") in chan_a_works):
            continue

        c_contexts = set(c.get("context_domains") or [])
        shares_context = bool(active_contexts and (c_contexts & active_contexts))
        if exclude_same_context and shares_context:
            continue

        if not has_place(c, method_question, struct_tok_map[cid]):
            continue

        # Structural similarity on de-jargonized 4-tuple + technique/branch tokens
        lex_struct = _idf_weighted_overlap(q_abs_tokens, struct_tok_map[cid], struct_idf)
        fts_struct = (15.0 / (15.0 + fts_card_ranks[cid])) if cid in fts_card_ranks else 0.0
        base_struct = max(lex_struct, 0.5 * lex_struct + 0.5 * fts_struct)
        if cid in vec_card_sims:
            sim_method = 0.60 * max(0.0, vec_card_sims[cid]) + 0.40 * base_struct
        else:
            sim_method = base_struct

        if sim_method <= 0.05:
            continue

        # Surface jargon & object-context similarity (high for same-domain clones like Plain Laser Compton)
        lex_surface = _idf_weighted_overlap(q_raw_tokens, surface_tok_map[cid], surface_idf)
        context_overlap = 1.0 if shares_context else 0.0
        sim_surface = 0.55 * context_overlap + 0.45 * lex_surface

        has_concrete_tech = bool(c.get("techniques"))
        cross_context_bonus = 0.15 if (not shares_context and has_concrete_tech) else 0.0

        # If a candidate shares the exact same context domain AND contributes zero distinct mathematical technique,
        # it is a surface-jargon clone rather than a methodological inspiration.
        if shares_context and not has_concrete_tech:
            continue

        contrastive_score = sim_method - lam * sim_surface + cross_context_bonus
        if contrastive_score <= 0.02:
            continue

        b_candidates.append(
            {
                **c,
                "channel": "B",
                "result_role": "method_inspiration_not_proof",
                "sim_method": round(sim_method, 6),
                "sim_surface": round(sim_surface, 6),
                "contrastive_score": round(contrastive_score, 6),
            }
        )

    channel_b = mmr_select(b_candidates, "contrastive_score", slot_b, mmr_diversity, struct_tok_map)
    for selected in channel_m + channel_b:
        selected["conventions"] = conventions_of(selected["document_id"]) if selected["document_id"] else None

    return {
        "query_plan": {
            "raw_query": raw_query,
            "effective_abstract_query": eff_abstract,
            "active_context_domains": sorted(active_contexts),
            "lambda_inspire": lam,
            "mmr_diversity": mmr_diversity,
            "slots": {"channel_a": slot_a, "channel_m": slot_m, "channel_b": slot_b},
        },
        "channels": {
            "channel_a_relevance": channel_a_hits[:slot_a],
            "channel_m_framework": channel_m,
            "channel_b_inspiration": channel_b,
        },
    }
