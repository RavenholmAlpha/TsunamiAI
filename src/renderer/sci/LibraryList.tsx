import { Fragment, type ReactNode } from "react";
import type { Language } from "../../shared/contracts.js";
import { LoadFailure } from "./LoadFailure";
import type { PagedList } from "./libraryData";

/** A search box, the entries found so far and a button that loads more. */
export function LibraryList<Item>({
  list,
  language,
  what,
  searchLabel,
  empty,
  keyOf,
  children,
}: {
  list: PagedList<Item>;
  language: Language;
  what: string;
  searchLabel: string;
  /** Shown when the library really has no such entries. */
  empty: string;
  keyOf: (item: Item) => string;
  children: (item: Item) => ReactNode;
}) {
  const zh = language === "zh-CN";
  const { items, total, query } = list;
  const number = (value: number) => value.toLocaleString(language);
  const searching =
    list.search.trim() !== query && (list.loading || list.error === undefined);
  return (
    <>
      <div className="sci-list-search">
        <input
          type="search"
          className="sci-input"
          value={list.search}
          onChange={(event) => list.setSearch(event.target.value)}
          aria-label={searchLabel}
          placeholder={searchLabel}
        />
        <span className="sci-list-count" role="status">
          {searching
            ? zh
              ? "正在搜索…"
              : "Searching…"
            : query && total !== undefined
              ? zh
                ? `匹配 ${number(total)} 条`
                : `${number(total)} ${total === 1 ? "match" : "matches"}`
              : ""}
        </span>
      </div>
      <LoadFailure loaded={list} what={what} language={language}>
        {items.length > 0 &&
          (zh ? "下面是上次加载的内容。" : "Below is what was loaded before.")}
      </LoadFailure>
      {total === undefined ? (
        list.error === undefined && (
          <p className="dock-artifact-hint">{zh ? "正在加载…" : "Loading…"}</p>
        )
      ) : items.length === 0 ? (
        <p className="dock-artifact-hint">
          {query
            ? zh
              ? `没有与“${query}”匹配的条目。`
              : `Nothing matches “${query}”.`
            : empty}
        </p>
      ) : (
        items.map((item) => (
          <Fragment key={keyOf(item)}>{children(item)}</Fragment>
        ))
      )}
      {list.hasMore && total !== undefined && (
        <button
          type="button"
          className="sci-mini-btn sci-list-more"
          onClick={list.loadMore}
        >
          {list.loadingMore
            ? zh
              ? "正在加载…"
              : "Loading…"
            : zh
              ? `加载更多（已显示 ${number(items.length)} / ${number(total)}）`
              : `Load more (${number(items.length)} of ${number(total)} shown)`}
        </button>
      )}
    </>
  );
}
