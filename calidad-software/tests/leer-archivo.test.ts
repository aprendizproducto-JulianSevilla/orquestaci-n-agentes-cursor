import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { esSecreto } from "../bot/lib/rutas";
import { leer } from "../bot/tools/leer_archivo_repositorio";

test("leer_no_sigue_symlink_fuera_del_clon", async () => {
  const raiz = await mkdtemp(join(tmpdir(), "calidad-clon-"));
  const fuera = await mkdtemp(join(tmpdir(), "calidad-fuera-"));
  try {
    const secreto = join(fuera, "secreto.txt");
    await writeFile(secreto, "contenido-externo-no-debe-leerse", "utf8");
    try {
      await symlink(secreto, join(raiz, "enlace.txt"), "file");
      const archivo = await leer(raiz, "enlace.txt");
      assert.equal(archivo.ok, false);
      if (!archivo.ok) {
        assert.equal(archivo.motivo, "enlace_simbolico");
      }
      assert.equal(JSON.stringify(archivo).includes("contenido-externo-no-debe-leerse"), false);
    } catch (error) {
      const codigo = error instanceof Error && "code" in error ? error.code : "";
      if (codigo !== "EPERM") {
        throw error;
      }
    }
    await symlink(fuera, join(raiz, "salida"), process.platform === "win32" ? "junction" : "dir");
    const anidado = await leer(raiz, "salida/secreto.txt");
    assert.equal(anidado.ok, false);
    if (!anidado.ok) {
      assert.equal(anidado.motivo, "enlace_simbolico");
    }
    assert.equal(JSON.stringify(anidado).includes("contenido-externo-no-debe-leerse"), false);
  } finally {
    await rm(raiz, { recursive: true, force: true });
    await rm(fuera, { recursive: true, force: true });
  }
});

test("lectura_rechaza_id_ecdsa_secrets_json_y_git_config", async () => {
  const raiz = await mkdtemp(join(tmpdir(), "calidad-secretos-"));
  try {
    await mkdir(join(raiz, ".git"));
    const archivos = ["id_ecdsa", "secrets.json", "secrets.yaml", "secrets.yml", "token.json", "claves/servidor.key", ".git/config"];
    await mkdir(join(raiz, "claves"));
    for (const relativo of archivos) {
      await writeFile(join(raiz, relativo), `secreto-de-${relativo}`, "utf8");
      assert.equal(esSecreto(relativo), true);
      const leido = await leer(raiz, relativo);
      assert.equal(leido.ok, false);
      if (!leido.ok) {
        assert.equal(leido.motivo, "secreto");
      }
      assert.equal(JSON.stringify(leido).includes(`secreto-de-${relativo}`), false);
    }
    assert.equal(esSecreto("src/app.ts"), false);
  } finally {
    await rm(raiz, { recursive: true, force: true });
  }
});
