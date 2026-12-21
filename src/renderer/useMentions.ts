import { useEffect, useMemo, useState } from "react";
import type {
  SciCardPage,
  SciDocumentPage,
  SciRunSummary,
} from "../shared/sci-contracts.js";
import {
  type LibraryKind,
  librarySearch,
  type Mention,
  type MentionQuery,
  mergeMentions,
  rankMentions,
} from "./mentions";

const MENU_SIZE = 20;
const SEARCH_DELAY_MS = 200;

interface LibraryMatches extends Record<LibraryKind, Mention[]> {
  projectId: string;
  query: string;
  error?: unknown;
}

/**
 * The entries of the `@` menu for what is being typed: files and recent runs of the project,
 * and papers, method cards and text blocks that the Host finds in the library.
 */
export function useMentions(
  mention: MentionQuery | undefined,
  projectId: string | undefined,
): {
  mentions: Mention[];
  /** Why the library could not be searched. */
  error?: unknown;
} {
  const open = mention !== undefined;
  const query = mention?.query ?? "";
  const [local, setLocal] = useState<{
    projectId?: string;
    files: string[];
    runs: string[];
  }>();
  const [library, setLibrary] = useState<LibraryMatches>();
  const { words, kinds } = useMemo(() => librarySearch(query), [query]);

  useEffect(() => {
    if (!open || local?.projectId === projectId) return;
    let cancelled = false;
    void Promise.all([
      window.tsunami
        .request("listProjectFiles", projectId ? { projectId } : {})
        .catch(() => []),
      projectId
        ? window.tsunami
            .request("sciRuns", { projectId, limit: 25 })
            .catch(() => undefined)
        : undefined,
    ]).then(([files, recent]) => {
      if (cancelled) return;
      const { runs = [] } = (recent ?? {}) as { runs?: SciRunSummary[] };
      setLocal({
        projectId,
        files: Array.isArray(files)
          ? files.filter((file): file is string => typeof file === "string")
          : [],
        runs: runs.map((run) => `run:${run.run_id}`),
      });
    });
    return () => {
      cancelled = true;
    };
  }, [open, projectId, local?.projectId]);

  useEffect(() => {
    if (!open || !projectId || !kinds.length) return;
    let stale = false;
    const search = async () => {
      const matches: LibraryMatches = {
        projectId,
        query,
        doc: [],
        card: [],
        block: [],
      };
      const params = {
        projectId,
        ...(words ? { query: words } : {}),
        limit: MENU_SIZE,
      };
      try {
        const [papers, cards] = await Promise.all([
          kinds.includes("doc")
            ? (window.tsunami.request(
                "sciDocuments",
                params,
              ) as Promise<SciDocumentPage>)
            : undefined,
          kinds.includes("card") || kinds.includes("block")
            ? (window.tsunami.request(
                "sciCards",
                params,
              ) as Promise<SciCardPage>)
            : undefined,
        ]);
        for (const paper of papers?.documents ?? [])
          matches.doc.push({
            target: `doc:${paper.document_id}`,
            title: paper.title,
          });
        for (const card of cards?.cards ?? []) {
          const title = card.section_title ?? card.title;
          matches.card.push({ target: `card:${card.card_id}`, title });
          for (const block of (card.anchor_block_ids ?? []).slice(0, 2))
            matches.block.push({ target: `block:${block}`, title });
        }
      } catch (error) {
        matches.error = error;
      }
      if (!stale) setLibrary(matches);
    };
    const timer = window.setTimeout(() => void search(), SEARCH_DELAY_MS);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [open, projectId, query, words, kinds]);

  const found =
    kinds.length && library?.projectId === projectId ? library : undefined;
  const mentions = useMemo(() => {
    if (!open) return [];
    // Until the Host has answered, what it found for the previous letters is narrowed down here.
    const fits = ({ target, title }: Mention) =>
      found?.query === query ||
      `${target} ${title ?? ""}`.toLowerCase().includes(words.toLowerCase());
    return mergeMentions(
      [
        rankMentions(
          local?.files ?? [],
          local?.runs ?? [],
          query,
          MENU_SIZE,
        ).map((target) => ({ target })),
        ...kinds.map((kind) => (found?.[kind] ?? []).filter(fits)),
      ],
      MENU_SIZE,
    );
  }, [open, query, words, kinds, local, found]);
  return { mentions, error: open ? found?.error : undefined };
}
