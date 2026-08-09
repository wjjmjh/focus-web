import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./app/App";
import { initSync } from "./services/sync";
import { runConsistencyCheck } from "./services/consistencyCheck";

function ServerUnreachable() {
  return (
    <div className="flex h-full items-center justify-center bg-surface p-6">
      <div className="w-full max-w-md rounded-xl border border-edge bg-card p-6 text-center">
        <span className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-red-500/10">
          <span className="h-3 w-3 rounded-full bg-red-400" />
        </span>
        <h1 className="mt-4 text-lg font-semibold text-zinc-100">
          Can't reach the storage server
        </h1>
        <p className="mt-2 text-sm text-zinc-400">
          Focus stores your data in your self-hosted backend. Make sure the
          stack is running, then retry:
        </p>
        <code className="mt-3 block rounded-lg bg-well px-3 py-2 text-sm text-emerald-300">
          docker compose up -d
        </code>
        <button
          type="button"
          onClick={() => location.reload()}
          className="mt-4 rounded-lg bg-white px-4 py-1.5 text-sm font-medium text-zinc-900 hover:bg-zinc-300"
        >
          Retry
        </button>
      </div>
    </div>
  );
}

async function boot(): Promise<React.ReactElement> {
  const status = await initSync().catch((err) => {
    console.error("Initial sync failed:", err);
    return "offline" as const;
  });
  if (status === "offline") return <ServerUnreachable />;
  await runConsistencyCheck().catch((err) =>
    console.error("Startup consistency check failed:", err),
  );
  return <App />;
}

void boot().then((element) => {
  createRoot(document.getElementById("root")!).render(<StrictMode>{element}</StrictMode>);
});
