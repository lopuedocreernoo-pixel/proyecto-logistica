import { useState } from "react";

export default function LoginPage({ onLogin, error, busy }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const submit = (event) => {
    event.preventDefault();
    onLogin(email.trim(), password);
  };

  return (
    <main className="login-page">
      <section className="login-card">
        <div className="login-brand">
          <img className="login-logo" src="/routix-logo.png" alt="Routix — Rutea, optimiza, entrega" />
        </div>
        <h1>Iniciar sesión</h1>
        <p>Ingresá con tu usuario y contraseña para continuar.</p>
        <form className="login-form" onSubmit={submit}>
          <label htmlFor="login-email">Usuario (correo electrónico)</label>
          <input
            id="login-email"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="nombre@empresa.com"
            required
            disabled={busy}
          />
          <label htmlFor="login-password">Contraseña</label>
          <input
            id="login-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Tu contraseña"
            required
            disabled={busy}
          />
          {error && <div className="login-error" role="alert">{error}</div>}
          <button className="button button-primary full-width" type="submit" disabled={busy}>
            {busy ? "Ingresando..." : "Ingresar"}
          </button>
        </form>
        <small className="login-footer">El sistema habilitará las funciones según tu perfil.</small>
      </section>
    </main>
  );
}
