"""JSON-friendly command line for local research workflows."""

import argparse
import json
import sys

from .core import MathSkillError, Project, read_json
from .sections import DOC_ROLES


def _parse_slots(value: str) -> tuple[int, int, int]:
    parts = [p.strip() for p in value.split(",")]
    if len(parts) != 3 or not all(p.isdigit() for p in parts):
        raise MathSkillError("--slots must be three comma-separated non-negative integers, e.g. 3,2,3")
    return (int(parts[0]), int(parts[1]), int(parts[2]))


def parser():
    p = argparse.ArgumentParser(
        prog="mathskill",
        description="Local knowledge, dual-track retrieval, bounded calculations and evidence. No runtime cloud calls.",
    )
    p.add_argument("--project", required=True, help="Explicit project root (not dependent on current directory)")
    subs = p.add_subparsers(dest="command", required=True)
    for name in ("init", "documents", "check", "rebuild", "doctor", "profiles"):
        subs.add_parser(name)

    ingest = subs.add_parser("ingest", help="Snapshot a project-relative source file or scoped directory")
    ingest.add_argument("source")
    ingest.add_argument("--id", required=True)
    ingest.add_argument("--title")
    ingest.add_argument("--work-id")
    ingest.add_argument("--version-label")
    ingest.add_argument("--relations", help="Project-relative JSON list of document relations")
    ingest.add_argument("--origin", choices=["literature", "user_derivation", "ai_draft"], default="literature")
    ingest.add_argument("--doc-role", choices=sorted(DOC_ROLES), default="auto")
    ingest.add_argument("--defer-index", action="store_true", help="Skip LanceDB rebuild for fast batch ingestion; run rebuild once afterward")

    sections = subs.add_parser("sections", help="List extracted parent sections, parse quality, and conventions")
    sections.add_argument("--document")

    card_extract = subs.add_parser("card-extract", help="Extract objective 4-tuple MethodCards per section")
    card_extract.add_argument("--document")

    subs.add_parser("card-add", help="Register an explicit validated MethodCard JSON").add_argument("json_file")

    cards = subs.add_parser("cards", help="List registered MethodCards")
    cards.add_argument("--document")

    radar_scan = subs.add_parser("radar-scan", help="Read-only L0 envelope scan for uncurated literature directories")
    radar_scan.add_argument("source")
    radar_scan.add_argument("--batch-id", default="default")

    radar_list = subs.add_parser("radar-list", help="List L0 discovery radar entries")
    radar_list.add_argument("--batch-id")

    search = subs.add_parser("search")
    search.add_argument("query")
    search.add_argument("--limit", type=int, default=5)
    search.add_argument("--document")
    search.add_argument("--mode", choices=["lexical", "fts", "semantic", "hybrid"], default="lexical")
    search.add_argument("--profile")
    search.add_argument("--lex-weight", type=float, default=0.5)

    route = subs.add_parser("route", help="Dynamic Three-Channel Router (A: Relevance, M: Framework Bridge, B: Inspiration)")
    route.add_argument("query", help="Concrete research/calculation query (Channel A & M)")
    route.add_argument("--abstract-query", help="De-jargonized mathematical structure/obstacle query (Channel B)")
    route.add_argument("--context-domain", help="Current application/physical context domain to contrast in Channel B")
    route.add_argument("--lambda-inspire", type=float, default=0.35, help="Surface-overlap penalty weight for Channel B")
    route.add_argument("--mmr-diversity", type=float, default=0.45, help="Technique-aware MMR diversity weight [0..1]")
    route.add_argument("--slots", default="3,2,3", help="Comma-separated Channel A,M,B slot quotas (default: 3,2,3)")
    route.add_argument("--profile", help="Optional local embedding profile for vector+BM25 hybrid routing")
    route.add_argument("--include-radar", action="store_true", help="Include read-only L0 radar entries in Channels M and B")
    route.add_argument("--exclude-same-context", action="store_true", help="Strictly exclude same context_domain in Channel B")

    subs.add_parser("show").add_argument("block_id")
    compute = subs.add_parser("compute", help="Execute a JSON mathematical task in a bounded worker and save provenance")
    compute.add_argument("task_json")
    compute.add_argument("--timeout", type=float, default=30)
    for name in ("profile-add", "vector-add", "card-vector-add", "review-add"):
        subs.add_parser(name).add_argument("json_file")
    vector = subs.add_parser("vector-search")
    vector.add_argument("json_file", help="JSON array containing one query vector")
    vector.add_argument("--profile", required=True)
    vector.add_argument("--limit", type=int, default=5)
    vector.add_argument("--document")
    embed = subs.add_parser("embed", help="Encode registered blocks and/or method cards using a local model")
    embed.add_argument("--profile", required=True)
    embed.add_argument("--document")
    embed.add_argument("--target", choices=["blocks", "cards", "all"], default="blocks")
    return p


def dispatch(args):
    if args.command == "init":
        project = Project.init(args.project)
        return {
            "status": "success",
            "schema_version": project.config["schema_version"],
            "runtime_network_policy": "local_only",
        }
    project = Project(args.project)
    if args.command == "doctor":
        from .runs import versions

        return {
            "status": "success",
            "versions": versions(),
            "schema_version": project.config["schema_version"],
            "runtime_network_policy": "local_only",
            "embedding_profile": project.config.get("embedding_profile"),
            "capabilities": [
                "dual_track_method_cards",
                "three_channel_dynamic_router",
                "l0_readonly_radar",
                "lancedb_fts_bm25",
            ],
            "limits": [
                "No automatic QFT amplitude generation",
                "PDF extraction is not OCR",
                "No model downloaded by default",
                "Method cards and radar entries are discovery indices, not citeable literature proof",
            ],
        }
    if args.command == "compute":
        from .runs import compute_record

        return compute_record(project, read_json(project.path(args.task_json, must_exist=True)), args.timeout)

    from .knowledge import KnowledgeBase
    from .reviews import add_review, apply_reviews

    kb = KnowledgeBase(project)
    if args.command == "ingest":
        project.path(args.source, must_exist=True)
        relations = read_json(project.path(args.relations, must_exist=True)) if args.relations else None
        return kb.ingest(
            args.source,
            args.id,
            args.title,
            args.origin,
            work_id=args.work_id,
            version_label=args.version_label,
            relations=relations,
            doc_role=args.doc_role,
            rebuild_index=not args.defer_index,
        )
    if args.command == "documents":
        return {"documents": kb.list_documents()}
    if args.command == "sections":
        secs = kb.list_sections(args.document)
        convs = (
            {args.document: kb.get_conventions(args.document)}
            if args.document
            else {d["document_id"]: kb.get_conventions(d["document_id"]) for d in kb.list_documents()}
        )
        return {"sections": secs, "conventions": convs}
    if args.command == "card-extract":
        cards = kb.extract_method_cards(args.document)
        return {"cards_created": len(cards), "cards": cards}
    if args.command == "card-add":
        return kb.save_method_card(read_json(project.path(args.json_file, must_exist=True)))
    if args.command == "cards":
        return {"cards": kb.list_method_cards(args.document)}
    if args.command == "radar-scan":
        return kb.radar_scan(args.source, batch_id=args.batch_id)
    if args.command == "radar-list":
        return {"entries": kb.list_radar(args.batch_id)}
    if args.command == "check":
        return kb.verify()
    if args.command == "rebuild":
        return kb.rebuild()
    if args.command == "show":
        return apply_reviews(project, [kb.get_block(args.block_id)])[0]
    if args.command == "search":
        if args.mode == "lexical":
            hits = kb.search(args.query, args.limit, args.document)
        elif args.mode == "fts":
            hits = kb.fts_search(args.query, args.limit, args.document)
        else:
            if not args.profile:
                raise MathSkillError(
                    f"{args.mode.capitalize()} search needs an explicit local embedding --profile; none is configured"
                )
            from .embeddings import local_vectors

            profile = kb.get_profile(args.profile)
            vector = local_vectors(project, profile, [args.query], query=True)[0]
            if args.mode == "semantic":
                hits = kb.vector_search(vector, args.profile, args.limit, args.document)
            else:
                hits = kb.hybrid_search(
                    args.query, vector, args.profile, args.limit, args.document, lex_weight=args.lex_weight
                )
        return {"mode": args.mode, "results": apply_reviews(project, hits)}
    if args.command == "route":
        slots = _parse_slots(args.slots)
        raw_vec = None
        abs_vec = None
        if args.profile:
            from .embeddings import local_vectors
            from .normalization import decontextualize_query

            profile = kb.get_profile(args.profile)
            eff_abs = args.abstract_query or decontextualize_query(args.query)
            raw_vec, abs_vec = local_vectors(project, profile, [args.query, eff_abs], query=True)
        routed = kb.route_search(
            args.query,
            abstract_query=args.abstract_query,
            current_domain=args.context_domain,
            lambda_inspire=args.lambda_inspire,
            mmr_diversity=args.mmr_diversity,
            slots=slots,
            profile_id=args.profile,
            raw_vector=raw_vec,
            abstract_vector=abs_vec,
            include_radar=args.include_radar,
            exclude_same_context=args.exclude_same_context,
        )
        routed["channels"]["channel_a_relevance"] = apply_reviews(
            project, routed["channels"]["channel_a_relevance"]
        )
        return routed
    if args.command == "review-add":
        return add_review(project, read_json(project.path(args.json_file, must_exist=True)))
    if args.command == "profile-add":
        return kb.save_profile(read_json(project.path(args.json_file, must_exist=True)))
    if args.command == "profiles":
        return {"profiles": [read_json(p) for p in sorted(project.path("catalog/embedding-profiles").glob("*.json"))]}
    if args.command == "vector-add":
        data = read_json(project.path(args.json_file, must_exist=True))
        if not isinstance(data, dict) or not isinstance(data.get("records"), list):
            raise MathSkillError("Expected {profile_id, records:[{block_id,vector}]}")
        return kb.add_vectors(kb.get_profile(data["profile_id"]), data["records"])
    if args.command == "card-vector-add":
        data = read_json(project.path(args.json_file, must_exist=True))
        if not isinstance(data, dict) or not isinstance(data.get("records"), list):
            raise MathSkillError("Expected {profile_id, records:[{card_id,vector}]}")
        return kb.add_card_vectors(kb.get_profile(data["profile_id"]), data["records"])
    if args.command == "vector-search":
        vector = read_json(project.path(args.json_file, must_exist=True))
        return {"results": apply_reviews(project, kb.vector_search(vector, args.profile, args.limit, args.document))}
    if args.command == "embed":
        from .cards import card_structural_text
        from .embeddings import local_vectors

        profile = kb.get_profile(args.profile)
        kb._assert_ready()
        summary = {"profile_id": args.profile}
        if args.target in {"blocks", "all"}:
            blocks = kb.list_blocks(args.document)
            if not blocks and args.target == "blocks":
                raise MathSkillError("No matching blocks to embed")
            records = []
            for start in range(0, len(blocks), 32):
                batch = blocks[start : start + 32]
                vectors = local_vectors(project, profile, [b["text"] for b in batch])
                records.extend({"block_id": b["block_id"], "vector": v} for b, v in zip(batch, vectors))
            if records:
                summary["blocks_embedded"] = kb.add_vectors(profile, records)["count"]
        if args.target in {"cards", "all"}:
            cards = kb.list_method_cards(args.document)
            if not cards and args.target == "cards":
                raise MathSkillError("No matching method cards to embed; run card-extract first")
            c_records = []
            for start in range(0, len(cards), 32):
                batch = cards[start : start + 32]
                vectors = local_vectors(project, profile, [card_structural_text(c) for c in batch])
                c_records.extend({"card_id": c["card_id"], "vector": v} for c, v in zip(batch, vectors))
            if c_records:
                summary["cards_embedded"] = kb.add_card_vectors(profile, c_records)["card_vectors"]
        return summary
    raise MathSkillError("Unknown command")


def main(argv=None):
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    args = parser().parse_args(argv)
    try:
        result = dispatch(args)
    except (ValueError, OSError, KeyError, RuntimeError, TypeError) as exc:
        result = {"status": "error", "error": {"type": type(exc).__name__, "message": str(exc)}}
    print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))
    return 2 if result.get("status") == "error" or result.get("ok") is False else 0


if __name__ == "__main__":
    raise SystemExit(main())
