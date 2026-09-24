import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { AppErrorBoundary, BootShell, ServerUnreachable, SignIn } from "./app/BootScreens";
import App from "./app/App";
import { initSync } from "./services/sync";
import { runConsistencyCheck } from "./services/consistencyCheck";
import { startRecurrenceMaterializer } from "./services/recurrenceMaterializer";

async function boot(): Promise<React.ReactElement> {
  const status = await initSync().catch((err) => {
    console.error("Initial sync failed:", err);
    return "offline" as const;
  });
  if (status === "offline") return <ServerUnreachable />;
  if (status === "unauthenticated") return <SignIn />;
  await runConsistencyCheck().catch((err) =>
    console.error("Startup consistency check failed:", err),
  );
  startRecurrenceMaterializer();
  return <App />;
}

// The shell renders immediately (U02); boot swaps in the real app.
const root = createRoot(document.getElementById("root")!);
root.render(
  <StrictMode>
    <BootShell />
  </StrictMode>,
);
void boot().then((element) => {
  root.render(
    <StrictMode>
      <AppErrorBoundary>{element}</AppErrorBoundary>
    </StrictMode>,
  );
});
