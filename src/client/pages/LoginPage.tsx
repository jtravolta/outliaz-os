import { useEffect, useState, type FormEvent } from "react";
import { ApiError, authApi } from "../api/client";
import { MotionToggleMenu, ThemeModeSwitch } from "../components/MotionControls";

export interface LoginPageProps {
  onAuthenticated: () => Promise<void> | void;
}

export function LoginPage({ onAuthenticated }: LoginPageProps) {
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [sentEmail, setSentEmail] = useState<string | null>(null);
  const [devToken, setDevToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get("token");
    if (!token) return;

    setVerifying(true);
    setError(null);
    authApi
      .verifyMagicLink(token)
      .then(async () => {
        window.history.replaceState({}, "", "/");
        await onAuthenticated();
      })
      .catch((err) => {
        setError(
          err instanceof ApiError
            ? err.message
            : "This sign-in link is invalid or has expired.",
        );
      })
      .finally(() => setVerifying(false));
  }, [onAuthenticated]);

  async function handleRequestLink(e: FormEvent) {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) {
      setError("Enter your work email address.");
      return;
    }

    setSubmitting(true);
    setError(null);
    setDevToken(null);
    try {
      const res = await authApi.requestMagicLink(trimmed);
      setSentEmail(trimmed);
      if (res.devToken) {
        setDevToken(res.devToken);
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Unable to send sign-in link right now.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCompleteDevSignIn() {
    if (!devToken) return;
    setVerifying(true);
    setError(null);
    try {
      await authApi.verifyMagicLink(devToken);
      await onAuthenticated();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Unable to complete sign-in.",
      );
    } finally {
      setVerifying(false);
    }
  }

  return (
    <main className="login-shell">
      <div className="login-floating-controls">
        <MotionToggleMenu />
        <ThemeModeSwitch />
      </div>
      <div className="login-card">
        <div>
          <span className="wordmark" style={{ fontSize: "26px" }}>
            outliaz
          </span>
          <h1
            style={{
              margin: "18px 0 0",
              fontSize: "24px",
              fontWeight: 600,
              letterSpacing: "-0.025em",
              lineHeight: 1.25,
            }}
          >
            Sign in to your workspace
          </h1>
          <p
            style={{
              margin: "8px 0 0",
              fontSize: "14px",
              color: "var(--text-secondary)",
            }}
          >
            Invite-only agency outbound workspace for prospect research,
            sequences, and reply management.
          </p>
        </div>

        {verifying ? (
          <div className="well" style={{ textAlign: "center", fontSize: "14px" }}>
            Verifying your sign-in link…
          </div>
        ) : null}

        {error ? (
          <div className="inline-alert" role="alert">
            {error}
          </div>
        ) : null}

        <a
          href="/api/auth/google/start"
          className="btn btn-secondary"
          style={{ width: "100%", textDecoration: "none" }}
        >
          Continue with Google
        </a>

        <div className="login-divider">or continue with email</div>

        <form
          onSubmit={handleRequestLink}
          style={{ display: "flex", flexDirection: "column", gap: "14px" }}
        >
          <div>
            <label htmlFor="login-email" className="field-sublabel">
              Work email address
            </label>
            <input
              id="login-email"
              type="email"
              required
              autoComplete="email"
              className="input"
              placeholder="name@agency.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <button
            type="submit"
            className="btn btn-primary"
            style={{ width: "100%" }}
            disabled={submitting || verifying}
          >
            {submitting ? "Sending link…" : "Send sign-in link"}
          </button>
        </form>

        {sentEmail ? (
          <div
            className="well"
            style={{ display: "flex", flexDirection: "column", gap: "12px" }}
          >
            <div style={{ fontSize: "13.5px", color: "var(--text-primary)" }}>
              Sign-in link prepared for <strong>{sentEmail}</strong>.
            </div>
            {devToken ? (
              <>
                <div style={{ fontSize: "12.5px", color: "var(--text-secondary)" }}>
                  Local preview mode is active. Use the button below to finish
                  signing in immediately.
                </div>
                <button
                  type="button"
                  className="btn btn-accent"
                  style={{ width: "100%" }}
                  disabled={verifying}
                  onClick={handleCompleteDevSignIn}
                >
                  {verifying ? "Signing in…" : "Complete sign-in"}
                </button>
              </>
            ) : (
              <div style={{ fontSize: "12.5px", color: "var(--text-secondary)" }}>
                Check your inbox and open the sign-in link to continue.
              </div>
            )}
          </div>
        ) : null}
      </div>
    </main>
  );
}
