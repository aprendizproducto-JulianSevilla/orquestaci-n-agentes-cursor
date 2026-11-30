import assert from "node:assert/strict";
import { access, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import canal, { atenderEliminarRuns } from "../bot/channels/limpieza";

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
