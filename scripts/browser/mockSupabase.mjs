// A small in-memory stand-in for Supabase Auth and PostgREST, used only by the browser checks.
// It answers the requests the app really sends (see src/state/*Repository.ts), and it applies
// the same rule as the RLS policies: every row belongs to the signed-in user and no one else
// can see or change it. No request ever reaches the real project.

const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");

export function createMockSupabase({ journeyMigrated = true } = {}) {
  const tables = new Map(); // name -> array of rows
  const users = new Map(); // email -> user
  const log = [];
  const rows = name => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name);
  };

  function addUser(email, password, displayName) {
    const user = {
      id: crypto.randomUUID(), aud: "authenticated", role: "authenticated", email,
      user_metadata: { display_name: displayName }, app_metadata: { provider: "email" },
      created_at: new Date().toISOString(),
    };
    users.set(email, { user, password });
    return user;
  }

  function session(user) {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const token = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: user.id, role: "authenticated", exp, aud: "authenticated" })}.mock`;
    return { access_token: token, token_type: "bearer", expires_in: 3600, expires_at: exp, refresh_token: crypto.randomUUID(), user };
  }

  function owner(request) {
    const token = (request.headers()["authorization"] ?? "").replace(/^Bearer /, "");
    try {
      return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).sub ?? null;
    } catch {
      return null; // the publishable key: an anonymous request
    }
  }

  const json = (route, status, body, headers = {}) =>
    route.fulfill({ status, contentType: "application/json", headers: { "access-control-allow-origin": "*", ...headers }, body: body === undefined ? "" : JSON.stringify(body) });

  async function handleAuth(route, url) {
    const request = route.request();
    if (url.pathname.endsWith("/token") && url.searchParams.get("grant_type") === "password") {
      const { email, password } = request.postDataJSON();
      const account = users.get(email);
      if (!account || account.password !== password) return json(route, 400, { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" });
      return json(route, 200, session(account.user));
    }
    if (url.pathname.endsWith("/user")) {
      const id = owner(request);
      const account = [...users.values()].find(item => item.user.id === id);
      return account ? json(route, 200, account.user) : json(route, 401, { msg: "invalid JWT" });
    }
    if (url.pathname.endsWith("/logout")) return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*" } });
    return json(route, 404, { msg: "not mocked" });
  }

  // Applies PostgREST filters such as owner_id=eq.<id> and order=created_at.
  function filtered(list, params) {
    let result = list;
    for (const [key, value] of params) {
      if (["select", "order", "offset", "limit", "on_conflict", "columns"].includes(key)) continue;
      if (value.startsWith("eq.")) result = result.filter(row => String(row[key]) === value.slice(3));
    }
    const order = params.get("order");
    if (order) {
      const keys = params.getAll("order").flatMap(item => item.split(",")).map(item => item.split(".")[0]);
      result = [...result].sort((a, b) => {
        for (const key of keys) {
          const compare = String(a[key] ?? "").localeCompare(String(b[key] ?? ""));
          if (compare) return compare;
        }
        return 0;
      });
    }
    const offset = Number(params.get("offset") ?? 0);
    const limit = params.has("limit") ? Number(params.get("limit")) : Infinity;
    return result.slice(offset, offset + limit);
  }

  const pick = (row, select) => {
    if (!select || select === "*") return row;
    return Object.fromEntries(select.split(",").map(column => [column, row[column] ?? null]));
  };

  async function handleRest(route, url) {
    const request = route.request();
    const table = url.pathname.split("/rest/v1/")[1];
    const user = owner(request);
    const method = request.method();
    log.push(`${method} ${table}`);
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" } });
    if (!journeyMigrated && table.startsWith("journey_")) {
      return json(route, 404, { code: "PGRST205", message: `Could not find the table 'public.${table}' in the schema cache` });
    }
    const params = url.searchParams;
    const select = params.get("select");
    const prefer = request.headers()["prefer"] ?? "";
    const single = (request.headers()["accept"] ?? "").includes("vnd.pgrst.object");
    const list = rows(table);
    // Row Level Security: only the owner's rows exist for this request.
    const mine = list.filter(row => user && row.owner_id === user);
    const respond = result => {
      if (single) return result.length ? json(route, 200, pick(result[0], select)) : json(route, 406, { code: "PGRST116", message: "0 rows" });
      if (!prefer.includes("return=representation") && method !== "GET") return route.fulfill({ status: 201, headers: { "access-control-allow-origin": "*" } });
      return json(route, 200, result.map(row => pick(row, select)));
    };

    if (method === "GET") return respond(filtered(mine, params));
    if (!user) return json(route, 401, { code: "42501", message: "permission denied" });

    if (method === "POST") {
      const body = request.postDataJSON();
      const incoming = (Array.isArray(body) ? body : [body]).map(row => ({ owner_id: user, ...row }));
      if (incoming.some(row => row.owner_id !== user)) return json(route, 403, { code: "42501", message: "new row violates row-level security policy" });
      const conflict = params.get("on_conflict") ?? (table === "organizers" || table === "journey_preferences" ? "owner_id" : "id");
      const saved = [];
      for (const row of incoming) {
        const existing = list.find(item => item[conflict] === row[conflict]);
        if (existing) {
          if (existing.owner_id !== user) return json(route, 403, { code: "42501", message: "row-level security" });
          if (prefer.includes("ignore-duplicates")) continue;
          if (prefer.includes("merge-duplicates")) { Object.assign(existing, row); saved.push(existing); continue; }
          return json(route, 409, { code: "23505", message: "duplicate key value violates unique constraint" });
        }
        const stored = { revision: table === "organizers" ? 1 : undefined, created_at: new Date().toISOString(), ...row };
        if (stored.revision === undefined) delete stored.revision;
        list.push(stored);
        saved.push(stored);
      }
      return respond(saved);
    }
    if (method === "PATCH") {
      const changes = request.postDataJSON();
      const matched = filtered(mine, params);
      for (const row of matched) Object.assign(row, changes);
      return respond(matched);
    }
    if (method === "DELETE") {
      const matched = new Set(filtered(mine, params));
      tables.set(table, list.filter(row => !matched.has(row)));
      return respond([...matched]);
    }
    return json(route, 405, { message: "not mocked" });
  }

  return {
    addUser,
    tables,
    log,
    rows,
    /** Attach to a Playwright BrowserContext. */
    /** Set to true to make every request fail the way it does without a connection. */
    offline: false,
    async attach(context) {
      // Intercepted requests skip Playwright's offline emulation, so the mock enforces it itself.
      const online = handler => route => this.offline ? route.abort("internetdisconnected") : handler(route, new URL(route.request().url()));
      await context.route(/\/auth\/v1\//, online(handleAuth));
      await context.route(/\/rest\/v1\//, online(handleRest));
      await context.route(/\/functions\/v1\//, route => json(route, 503, { error: "Edge Functions are not mocked" }));
    },
  };
}
