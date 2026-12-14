import { login } from "@/app/actions";

export default async function Login({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <section className="card" style={{ maxWidth: 420, margin: "40px auto" }}>
      <h2>Sign in</h2>
      <p className="muted small">Only the owner (OWNER_EMAIL) can sign in. The first sign-in sets the password.</p>
      {error && <p className="notice error">{error}</p>}
      <form action={login} className="stack">
        <div>
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" required autoComplete="email" />
        </div>
        <div>
          <label htmlFor="password">Password</label>
          <input id="password" name="password" type="password" required autoComplete="current-password" />
        </div>
        <button className="primary">Sign in</button>
      </form>
    </section>
  );
}
