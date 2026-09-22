import { Component, useState, type ReactNode } from "react";

export function ServerUnreachable() {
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
          Focus stores your data in your self-hosted backend, which isn't
          answering right now.
        </p>
        <details className="mt-3 text-left">
          <summary className="cursor-pointer text-sm text-zinc-400 hover:text-zinc-200">
            I run the server myself
          </summary>
          <code className="mt-2 block rounded-lg bg-well px-3 py-2 text-sm text-emerald-300">
            docker compose up -d
          </code>
        </details>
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

export function SignIn() {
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

export function BootShell() {
  return (
    <div className="flex h-full items-center justify-center bg-surface">
      <div className="flex items-center gap-3 text-zinc-400">
        <span className="flex h-8 w-8 animate-pulse items-center justify-center rounded-full bg-emerald-400/80">
          <span className="h-2.5 w-2.5 rounded-full bg-card" />
        </span>
        <span className="text-sm">Starting Focus…</span>
      </div>
    </div>
  );
}

/**
 * Last-resort error boundary (U02): a rendering crash shows a recoverable
 * screen instead of a blank page; local data is untouched.
 */
export class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error("[focus] fatal render error:", error);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="flex h-full items-center justify-center bg-surface p-6">
        <div className="w-full max-w-md rounded-xl border border-edge bg-card p-6 text-center">
          <h1 className="text-lg font-semibold text-zinc-100">Something went wrong</h1>
          <p className="mt-2 text-sm text-zinc-400">
            The app hit an unexpected error. Your data is safe — reloading usually fixes it.
          </p>
          <button
            type="button"
            onClick={() => location.reload()}
            className="mt-4 rounded-lg bg-white px-4 py-1.5 text-sm font-medium text-zinc-900 hover:bg-zinc-300"
          >
            Reload
          </button>
        </div>
      </div>
    );
  }
}

