import { StrictMode, useState } from "react";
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

function SignIn() {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const res = await fetch(`/api/auth/${mode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error ?? "Something went wrong.");
        return;
      }
      location.reload();
    } catch {
      setError("The server could not be reached.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full items-center justify-center bg-surface p-6">
      <div className="w-full max-w-sm rounded-xl border border-edge bg-card p-6">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-emerald-400">
            <span className="h-2.5 w-2.5 rounded-full bg-card" />
          </span>
          <h1 className="text-lg font-semibold text-zinc-100">Focus</h1>
        </div>
        <p className="mt-1 text-sm text-zinc-500">
          {mode === "login" ? "Sign in to your workspace." : "Create your account."}
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          className="mt-5 space-y-3"
        >
          <input
            autoFocus
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="Username"
            aria-label="Username"
            autoComplete="username"
            className="w-full rounded-lg border border-edge bg-well px-3 py-2 text-sm outline-none focus:border-emerald-500/60"
          />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password"
            aria-label="Password"
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            className="w-full rounded-lg border border-edge bg-well px-3 py-2 text-sm outline-none focus:border-emerald-500/60"
          />
          {error && <p className="text-sm text-red-400">{error}</p>}
          <button
            type="submit"
            disabled={busy || !username.trim() || password.length === 0}
            className="w-full rounded-lg bg-white px-3 py-2 text-sm font-medium text-zinc-900 hover:bg-zinc-300 disabled:opacity-50"
          >
            {mode === "login" ? "Sign in" : "Create account"}
          </button>
        </form>
        <button
          type="button"
          onClick={() => {
            setMode(mode === "login" ? "register" : "login");
            setError(undefined);
          }}
          className="mt-4 text-sm text-zinc-500 hover:text-zinc-200"
        >
          {mode === "login" ? "No account yet? Create one" : "Have an account? Sign in"}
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
  if (status === "unauthenticated") return <SignIn />;
  await runConsistencyCheck().catch((err) =>
    console.error("Startup consistency check failed:", err),
  );
  return <App />;
}

void boot().then((element) => {
  createRoot(document.getElementById("root")!).render(<StrictMode>{element}</StrictMode>);
});
