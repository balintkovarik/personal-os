import { useState, type FormEvent } from "react";
import { login } from "../data/sync";
import { Button, TextInput } from "../ui/controls";
import { LargeTitle, Page, SectionHeader } from "../ui/layout";

/** Shown when the app runs on the server and nobody is signed in. */
export function LoginPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(await login(username.trim(), password).catch(() => "The server cannot be reached."));
    setBusy(false);
  }
  return (
    <Page tabs={false}>
      <LargeTitle>Sign in</LargeTitle>
      <form onSubmit={submit} className="formStack">
        <TextInput aria-label="Username" placeholder="Username" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
        <TextInput aria-label="Password" placeholder="Password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        <Button type="submit" block disabled={busy || !username.trim() || !password}>{busy ? "Signing in…" : "Sign in"}</Button>
      </form>
      {error && <SectionHeader>{error}</SectionHeader>}
    </Page>
  );
}
