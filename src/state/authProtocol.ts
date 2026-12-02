import type { SupabaseClient } from "@supabase/supabase-js";

type Auth = Pick<SupabaseClient["auth"],
  "signUp" | "signInWithPassword" | "resetPasswordForEmail" | "updateUser" |
  "verifyOtp" | "exchangeCodeForSession">;

export type AuthMode = "login" | "signup" | "forgot" | "password";

export function profileFirstName(displayName: unknown) {
  return typeof displayName === "string" ? displayName.trim().split(/\s+/)[0] : "";
}

export async function submitAuth(auth: Auth, mode: AuthMode, origin: string, email: string, password: string, firstName = "") {
  const callback = new URL("/auth/callback", origin);
  if (mode === "login") {
    const result = await auth.signInWithPassword({ email, password });
    if (!result.error) return { path: "/" };
    return { error: result.error.code === "email_not_confirmed"
      ? "Confirm your email before signing in."
      : "Sign-in failed. Check your email and password and try again." };
  }
  if (mode === "signup") {
    const name = firstName.trim();
    if (!name || name.length > 80) return { error: "Enter a first name of up to 80 characters." };
    const result = await auth.signUp({
      email, password, options: { emailRedirectTo: callback.href, data: { display_name: name } },
    });
    if (result.error) return { error: "Account creation failed. Check your email and choose a stronger password, or try again later." };
    return result.data.session
      ? { path: "/" }
      : { status: "Check your inbox for a confirmation link. You can sign in after confirming your email." };
  }
  if (mode === "forgot") {
    callback.searchParams.set("flow", "recovery");
    const result = await auth.resetPasswordForEmail(email, { redirectTo: callback.href });
    if (result.error && result.error.status !== 404) return { error: "The request could not be completed. Try again in a few minutes." };
    return { status: "If this email has an account, a reset link will arrive shortly." };
  }
  const result = await auth.updateUser({ password });
  return result.error
    ? { error: "Password could not be updated. Open a fresh reset link and try again." }
    : { path: "/account" };
}

export async function exchangeAuthCallback(auth: Auth, search: string) {
  const params = new URLSearchParams(search);
  const code = params.get("code");
  const tokenHash = params.get("token_hash");
  const type = params.get("type");
  if (params.has("error") || params.has("error_code")) throw new Error("Invalid account link.");
  if (tokenHash && (type === "email" || type === "recovery")) {
    const result = await auth.verifyOtp({ token_hash: tokenHash, type });
    if (result.error) throw new Error("Invalid account link.");
    return type === "recovery" ? "/account/password" : "/";
  }
  if (!code) throw new Error("Invalid account link.");
  const result = await auth.exchangeCodeForSession(code);
  if (result.error) throw new Error("Invalid account link.");
  return params.get("flow") === "recovery" ? "/account/password" : "/";
}
