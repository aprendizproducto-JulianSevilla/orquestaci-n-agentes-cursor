import assert from "node:assert/strict";
import { access, mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import canal, { atenderEliminarRuns } from "../bot/channels/limpieza";
import { raizProyecto } from "../bot/lib/rutas";

function peticion(token?: string): Request {
  const headers = new Headers();
  if (token !== undefined) {
    headers.set("authorization", `Bearer ${token}`);
  }
  return new Request("http://127.0.0.1/eliminar-runs", { method: "POST", headers });
}

async function existe(ruta: string): Promise<boolean> {
  try {
    await access(ruta);
    return true;
  } catch {
    return false;
  }
}

test("eliminar_runs_borra_solo_la_sesion_valida", async () => {
  const previo = process.env.CALIDAD_LIMPIEZA_TOKEN;
  const token = "token-limpieza-local";
  process.env.CALIDAD_LIMPIEZA_TOKEN = token;
  const dir = await mkdtemp(join(tmpdir(), "calidad-sesiones-"));
  const valida = join(dir, "ses_ok");
  const otra = join(dir, "ses_otra");
  try {
    const ruta = canal.routes?.find((item) => item.method === "POST" && item.path === "/eliminar-runs");
    assert.ok(ruta?.bodySchema);
    const esquema = ruta.bodySchema as { safeParse: (valor: unknown) => { success: boolean } };
    assert.equal(esquema.safeParse({ ids: ["ses_ok", "NO", "../ses_otra"] }).success, false);
    assert.equal(esquema.safeParse({ ids: ["ses_ok"] }).success, true);
    assert.equal(esquema.safeParse({ ids: ["ses_OK"] }).success, false);

    await mkdir(valida);
    await writeFile(join(valida, "state.json"), "{}", "utf8");
    await mkdir(otra);
    await writeFile(join(otra, "state.json"), "{}", "utf8");

    const sinCredencial = await atenderEliminarRuns(peticion(), ["ses_ok"], dir);
    assert.equal(sinCredencial.status, 401);
    const credencialMala = await atenderEliminarRuns(peticion("otro-token"), ["ses_ok"], dir);
    assert.equal(credencialMala.status, 403);
    assert.equal(await existe(valida), true);
    assert.equal(await existe(otra), true);

    const malformado = await atenderEliminarRuns(peticion(token), ["ses_ok", "../ses_otra", "SES_X"], dir);
    assert.equal(malformado.status, 400);
    const cuerpoMal = (await malformado.json()) as { rechazados: string[] };
    assert.deepEqual(cuerpoMal.rechazados, ["../ses_otra", "SES_X"]);
    assert.equal(await existe(valida), true);
    assert.equal(await existe(otra), true);

    const sinRuta = await ruta.handler(peticion(), { body: { ids: ["ses_ok"] } } as never);
    assert.equal(sinRuta.status, 401);
    assert.equal(await existe(valida), true);

    const autorizado = await atenderEliminarRuns(peticion(token), ["ses_ok"], dir);
    assert.equal(autorizado.status, 200);
    const cuerpo = (await autorizado.json()) as { borrados: string[]; fallidos: string[] };
    assert.deepEqual(cuerpo.borrados, ["ses_ok"]);
    assert.deepEqual(cuerpo.fallidos, []);
    assert.equal(await existe(valida), false);
    assert.equal(await existe(otra), true);
  } finally {
    if (previo === undefined) {
      delete process.env.CALIDAD_LIMPIEZA_TOKEN;
    } else {
      process.env.CALIDAD_LIMPIEZA_TOKEN = previo;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

function rutaDe(method: string, path: string) {
  const ruta = canal.routes?.find((item) => item.method === method && item.path === path);
  assert.ok(ruta);
  return ruta;
}

function sinBearer(path: string, method: string): Request {
  return new Request(`http://127.0.0.1${path}`, { method });
}

async function firmaData(): Promise<string> {
  const dir = join(raizProyecto(), "data");
  let nombres: string[] = [];
  try {
    nombres = await readdir(dir);
  } catch {
    nombres = [];
  }
  const relevantes = nombres.filter((nombre) => nombre === "metricas.json" || nombre === "historial.json" || nombre.endsWith(".tmp"));
  const partes: string[] = [];
  for (const nombre of relevantes.sort()) {
    partes.push(`${nombre}:${await readFile(join(dir, nombre), "utf8")}`);
  }
  if (!relevantes.includes("metricas.json")) {
    partes.push("metricas.json:ausente");
  }
  if (!relevantes.includes("historial.json")) {
    partes.push("historial.json:ausente");
  }
  return partes.sort().join("\n");
}

test("instantanea_sin_bearer_responde_401_y_no_persiste", async () => {
  const previo = process.env.CALIDAD_LIMPIEZA_TOKEN;
  process.env.CALIDAD_LIMPIEZA_TOKEN = "token-limpieza-local";
  const antes = await firmaData();
  try {
    const ruta = rutaDe("POST", "/instantanea");
    const respuesta = await ruta.handler(
      sinBearer("/instantanea", "POST"),
      { body: { evaluaciones: 999999, evaluacionesLineas: ["no-persistir"], logs: ["no-persistir"] } } as never,
    );
    assert.equal(respuesta.status, 401);
    assert.equal(await firmaData(), antes);
  } finally {
    if (previo === undefined) {
      delete process.env.CALIDAD_LIMPIEZA_TOKEN;
    } else {
      process.env.CALIDAD_LIMPIEZA_TOKEN = previo;
    }
  }
});

test("lecturas_de_limpieza_sin_bearer_responden_401", async () => {
  const previo = process.env.CALIDAD_LIMPIEZA_TOKEN;
  process.env.CALIDAD_LIMPIEZA_TOKEN = "token-limpieza-local";
  const antes = await firmaData();
  try {
    for (const path of ["/plan", "/metricas", "/duplicados-codigo", "/verificacion", "/historial"]) {
      const respuesta = await rutaDe("GET", path).handler(sinBearer(path, "GET"), { query: {} } as never);
      assert.equal(respuesta.status, 401);
    }
    const metricas = await rutaDe("GET", "/metricas").handler(sinBearer("/metricas", "GET"), { query: {} } as never);
    assert.equal(metricas.status, 401);
    assert.equal(await firmaData(), antes);
  } finally {
    if (previo === undefined) {
      delete process.env.CALIDAD_LIMPIEZA_TOKEN;
    } else {
      process.env.CALIDAD_LIMPIEZA_TOKEN = previo;
    }
  }
});

test("cliente_envia_bearer_en_lecturas_e_instantanea", async () => {
  const puente = globalThis as { VITE_CALIDAD_LIMPIEZA_TOKEN?: string };
  const previo = puente.VITE_CALIDAD_LIMPIEZA_TOKEN;
  puente.VITE_CALIDAD_LIMPIEZA_TOKEN = "token-panel";
  const llamadas: Array<{ url: string; autorizacion: string | null }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    llamadas.push({ url: String(input), autorizacion: new Headers(init?.headers).get("authorization") });
    return new Response("{}", { status: 500 });
  }) as typeof fetch;
  try {
    const especificador = ["../frontend/src/api.ts"].join("");
    const api = (await import(especificador)) as {
      cargarPlan: () => Promise<unknown>;
      cargarAnalisis: () => Promise<unknown>;
      cargarMetricas: () => Promise<unknown>;
      guardarInstantanea: (datos: { evaluaciones: number; evaluacionesLineas: string[]; logs: string[] }) => Promise<void>;
    };
    await assert.rejects(() => api.cargarPlan());
    await assert.rejects(() => api.cargarAnalisis());
    await assert.rejects(() => api.cargarMetricas());
    await assert.rejects(() => api.guardarInstantanea({ evaluaciones: 1, evaluacionesLineas: [], logs: [] }));
    assert.deepEqual(
      llamadas.map((llamada) => llamada.url),
      [
        "/agent/v1/channels/limpieza/plan",
        "/agent/v1/channels/limpieza/duplicados-codigo",
        "/agent/v1/channels/limpieza/metricas",
        "/agent/v1/channels/limpieza/instantanea",
      ],
    );
    for (const llamada of llamadas) {
      assert.equal(llamada.autorizacion, null);
    }
  } finally {
    globalThis.fetch = original;
    if (previo === undefined) {
      delete puente.VITE_CALIDAD_LIMPIEZA_TOKEN;
    } else {
      puente.VITE_CALIDAD_LIMPIEZA_TOKEN = previo;
    }
  }
});

test("token_limpieza_solo_en_el_proxy", async () => {
  const api = await readFile(join(raizProyecto(), "frontend", "src", "api.ts"), "utf8");
  const proxy = await readFile(join(raizProyecto(), "frontend", "vite.config.ts"), "utf8");
  assert.equal(api.includes("VITE_CALIDAD_LIMPIEZA_TOKEN"), false);
  assert.equal(api.includes("tokenLimpieza"), false);
  assert.equal(api.includes("CALIDAD_LIMPIEZA_TOKEN"), false);
  assert.equal(api.includes("Authorization"), false);
  assert.match(proxy, /process\.env\.CALIDAD_LIMPIEZA_TOKEN/);
  assert.match(proxy, /authorization: `Bearer \$\{tokenLimpieza\}`/);
});
