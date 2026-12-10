import { useState } from "react";
import { createRoot } from "react-dom/client";
import { PullRequestPanel } from "../src/renderer/PullRequestPanel.js";

const pending = new Map<string, Array<(value: unknown) => void>>();
const request = (
  method: "listPullRequests" | "createPullRequest",
  params: Record<string, unknown>,
) =>
  new Promise<unknown>((resolve) => {
    const key = `${method}:${params.projectId}`;
    const queue = pending.get(key) ?? [];
    queue.push(resolve);
    pending.set(key, queue);
  });
const resolveList = (id: string) => {
  for (const resolve of pending.get(`listPullRequests:${id}`) ?? [])
    resolve([
      {
        number: 1,
        title: `PR for ${id}`,
        url: `https://example.test/${id}`,
        headRefName: id,
        isDraft: false,
        reviewDecision: "",
        checks: { passed: 0, failed: 0, pending: 0 },
        checkDetails: [],
      },
    ]);
  pending.delete(`listPullRequests:${id}`);
};
function Fixture() {
  const [project, setProject] = useState("A");
  return (
    <>
      <button onClick={() => setProject("A")}>Project A</button>
      <button onClick={() => setProject("B")}>Project B</button>
      <button onClick={() => resolveList("A")}>Resolve A list</button>
      <button onClick={() => resolveList("B")}>Resolve B list</button>
      <button
        onClick={() => {
          for (const resolve of pending.get("createPullRequest:A") ?? [])
            resolve({ url: "https://example.test/created-A" });
          pending.delete("createPullRequest:A");
        }}
      >
        Resolve A create
      </button>
      <PullRequestPanel
        projectId={project}
        language="en-US"
        request={request}
        openExternal={() => undefined}
      />
    </>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
