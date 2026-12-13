// Live check of the Notte vault path (lib/vault.ts) against the real API: a throwaway vault, a made-up login for
// https://vault-check.example.com, and cleanup at the end. Run it with ./vault-check.sh (Docker); it needs only
// NOTTE_API_KEY. No browser session, no model call. Never prints a password: the round trip is compared in-process.
//
// Calls, in order (about 12 vault API calls):
//   1. save a new login        create the vault, list, has, add
//   2. list logins             list
//   3. replace the username    has, get (keeps the stored password and 2FA seed), add
//   4. load it for a run       has, get, then {{secret:vault.*}} resolve to the stored values (fresh TOTP code)
//   5. delete the login        delete, then has == false
//   6. delete the vault        delete vault
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "vault-check-"));
if (!process.env.NOTTE_API_KEY) {
  console.error("Set NOTTE_API_KEY (in .env) first.");
  process.exit(1);
}

const { saveLogin, listLogins, deleteLogin, preloadVaultSecrets, totp } = await import("../lib/vault");
const { resolveSecrets, clearSecrets } = await import("../lib/react-agent/secrets");
const { notte } = await import("../lib/notte");
const { read } = await import("../lib/store");

const user = `vault-check-${Date.now()}`;
const url = "https://vault-check.example.com/login";
const password = crypto.randomBytes(18).toString("base64url");
const seed = "JBSWY3DPEHPK3PXP";
let ok = true;
const check = (label: string, pass: boolean) => {
  console.log(`${pass ? "ok  " : "FAIL"} ${label}`);
  ok &&= pass;
};

try {
  const saved = await saveLogin({ url, purpose: "other", label: "vault check", username: "check-user", password, mfaSecret: seed }, user);
  check("1. saved a new login, write-only response", saved.passwordSet && saved.mfaSet && !JSON.stringify(saved).includes(password));
  const vaultId = read().users.find((u) => u.id === user)?.vaultId;
  check(`   vault created (${vaultId ?? "none"})`, Boolean(vaultId));

  const list = await listLogins(user);
  check("2. listed it, with no secret in the list", list.length === 1 && list[0].domain === "example.com" && !JSON.stringify(list).includes(password));

  await saveLogin({ url, purpose: "other", username: "check-user-2" }, user);
  const after = await listLogins(user);
  check("3. replaced the username, kept the password and 2FA", after[0]?.username === "check-user-2" && after[0]?.mfaSet === true);

  const p = await preloadVaultSecrets("run_check", url, user);
  check("4. a run gets placeholders only", JSON.stringify(p) === JSON.stringify({ username: "{{secret:vault.username}}", password: "{{secret:vault.password}}", mfa: "{{secret:vault.mfa}}" }));
  check("   placeholders resolve to the stored values", resolveSecrets("run_check", "{{secret:vault.password}}") === password && resolveSecrets("run_check", "{{secret:vault.username}}") === "check-user-2");
  const code = resolveSecrets("run_check", "{{secret:vault.mfa}}");
  check("   2FA placeholder is a fresh TOTP code", code === totp(seed) || code === totp(seed, Date.now() - 30_000));
  clearSecrets("run_check");

  await deleteLogin(url, user);
  check("5. deleted the login", !(await notte().Vault({ vault_id: vaultId! }).hasCredential(url)));

  await notte().Vault({ vault_id: vaultId! }).delete();
  check("6. deleted the throwaway vault", true);
} catch (e) {
  // Our messages only; an SDK error could echo a request body, so print its name, not its text.
  console.error("FAIL", e instanceof Error ? `${e.name}${/^(A password|Add a username|The 2FA|Use an http|Set NOTTE)/.test(e.message) ? `: ${e.message}` : ""}` : "error");
  ok = false;
} finally {
  fs.rmSync(process.env.DATA_DIR!, { recursive: true, force: true });
}
console.log(ok ? "\nThe Notte vault path works end to end." : "\nSomething failed (see above). A vault named caffeine-crew-" + user + " may need deleting in the Notte console.");
process.exit(ok ? 0 : 1);
