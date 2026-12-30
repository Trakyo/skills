export default function Signup() {
  return (
    <main>
      <h1>Create your account</h1>
      <form method="post" action="/api/signup">
        <input name="email" type="email" required />
        <button type="submit">Sign up</button>
      </form>
    </main>
  );
}
