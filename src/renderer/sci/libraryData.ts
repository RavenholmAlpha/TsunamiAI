import { useCallback, useEffect, useRef, useState } from "react";

const PAGE_SIZE = 50;
/** The Host sends at most this many entries at once. */
const MAX_PAGE_SIZE = 500;
const SEARCH_DELAY_MS = 300;

export interface Loaded<Data> {
  /** The last data that could be loaded; undefined before that. */
  data?: Data;
  /** Why the latest attempt failed; undefined after a success. */
  error?: unknown;
  loading: boolean;
  /** Loads again; the promise is fulfilled when that has succeeded or failed. */
  reload(): Promise<void>;
}

/**
 * Loads something from the Host while active, and again whenever it becomes active or load
 * changes. A failure keeps what load had returned before. What may have changed during a load is
 * loaded once more after it: beside an import every answer would be outdated before it arrives.
 * It is also loaded again after a lost connection, because the Host repeats only a limited number
 * of the events that were missed meanwhile.
 */
export function useLoaded<Data>(
  load: () => Promise<Data>,
  active = true,
): Loaded<Data> {
  const [state, setState] = useState<
    Omit<Loaded<Data>, "reload"> & { load: () => Promise<Data> }
  >({ load, loading: true });
  const running = useRef<{
    load: () => Promise<Data>;
    again: boolean;
    done: Promise<void>;
  }>(undefined);
  const reload = useCallback(() => {
    if (running.current?.load === load) {
      running.current.again = true;
      return running.current.done;
    }
    const attempt = { load, again: false, done: Promise.resolve() };
    running.current = attempt;
    const settle = (patch: Partial<Omit<Loaded<Data>, "reload">>) => {
      if (running.current === attempt)
        setState((current) => ({
          ...(current.load === load ? current : { load, loading: true }),
          ...patch,
        }));
    };
    const run = async () => {
      settle({ loading: true });
      do {
        attempt.again = false;
        await load().then(
          (data) => settle({ data, error: undefined }),
          (error) => settle({ error }),
        );
      } while (attempt.again && running.current === attempt);
      settle({ loading: false });
      if (running.current === attempt) running.current = undefined;
    };
    attempt.done = run();
    return attempt.done;
  }, [load]);
  useEffect(() => {
    if (!active) return;
    void reload();
    return window.tsunami?.hostConnection?.onState(({ state }) => {
      if (state === "connected") void reload();
    });
  }, [active, reload]);
  return {
    ...(state.load === load
      ? { data: state.data, error: state.error, loading: state.loading }
      : { loading: true }),
    reload,
  };
}

export interface Page<Item> {
  items: Item[];
  /** How many entries match, on this page or not. */
  total: number;
}

export type LoadPage<Item> = (page: {
  limit: number;
  offset: number;
  query?: string;
}) => Promise<Page<Item>>;

export interface PagedList<Item> {
  /** What is typed into the search box; the request follows after a short pause. */
  search: string;
  setSearch(text: string): void;
  /** The search that items and total belong to. */
  query: string;
  items: Item[];
  /** Undefined until the first page has arrived. */
  total?: number;
  /** Why the latest attempt failed; the items are then those loaded before. */
  error?: unknown;
  loading: boolean;
  hasMore: boolean;
  /** Entries beyond those shown are on their way. */
  loadingMore: boolean;
  loadMore(): void;
  /** Loads as many entries as are shown again. */
  reload(): void;
}

interface PagedState<Item> {
  loadPage: LoadPage<Item>;
  query: string;
  items: Item[];
  total?: number;
  error?: unknown;
  loading: boolean;
  loadingMore: boolean;
  complete: boolean;
}

/** A searchable list that arrives in pages; a late answer never replaces a newer one. */
export function usePagedList<Item>(
  loadPage: LoadPage<Item>,
  keyOf: (item: Item) => string,
  active: boolean,
): PagedList<Item> {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const nothing: PagedState<Item> = {
    loadPage,
    query,
    items: [],
    loading: true,
    loadingMore: false,
    complete: false,
  };
  const [state, setState] = useState(nothing);
  const shown = state.loadPage === loadPage ? state : nothing;
  const newest = useRef(0);
  const wanted = useRef(PAGE_SIZE);
  // Set while the Host may no longer send what is shown.
  const outdated = useRef(true);
  const latest = useRef({ keyOf, shown });
  latest.current = { keyOf, shown };

  useEffect(() => {
    const timer = window.setTimeout(
      () => setQuery(search.trim()),
      SEARCH_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [search]);

  const load = useCallback(async () => {
    const attempt = ++newest.current;
    const { keyOf: key, shown: before } = latest.current;
    const known = new Map<string, Item>();
    if (!outdated.current)
      for (const item of before.items) known.set(key(item), item);
    setState({
      ...before,
      loading: true,
      loadingMore: wanted.current > before.items.length,
    });
    try {
      let count: number;
      let total: number;
      do {
        count = known.size;
        const page = await loadPage({
          limit: Math.min(MAX_PAGE_SIZE, wanted.current - count),
          offset: count,
          ...(query ? { query } : {}),
        });
        if (attempt !== newest.current) return;
        for (const item of page.items) known.set(key(item), item);
        total = page.total;
      } while (
        known.size > count &&
        known.size < Math.min(wanted.current, total)
      );
      outdated.current = false;
      setState({
        loadPage,
        query,
        items: [...known.values()],
        total,
        loading: false,
        loadingMore: false,
        complete: known.size === count || known.size >= total,
      });
    } catch (error) {
      if (attempt === newest.current)
        setState({ ...before, error, loading: false, loadingMore: false });
    }
  }, [loadPage, query]);

  const reload = useCallback(() => {
    outdated.current = true;
    void load();
  }, [load]);

  useEffect(() => {
    wanted.current = PAGE_SIZE;
  }, [loadPage, query]);
  useEffect(() => {
    if (active) reload();
  }, [active, reload]);

  const loadMore = useCallback(() => {
    wanted.current = latest.current.shown.items.length + PAGE_SIZE;
    void load();
  }, [load]);

  return {
    search,
    setSearch,
    query: shown.query,
    items: shown.items,
    total: shown.total,
    error: shown.error,
    loading: shown.loading,
    hasMore: shown.total !== undefined && !shown.complete,
    loadingMore: shown.loadingMore,
    loadMore,
    reload,
  };
}
