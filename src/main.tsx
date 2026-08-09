import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./app/App";
import { initSync } from "./services/sync";
import { runConsistencyCheck } from "./services/consistencyCheck";

async function boot(): Promise<void> {
  // Pull/push against the sync server (fast no-op when it is unreachable),
  // then repair invariants on whatever state we ended up with.
  await initSync().catch((err) => console.error("Initial sync failed:", err));
  await runConsistencyCheck().catch((err) =>
    console.error("Startup consistency check failed:", err),
  );
}

void boot().finally(() => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
