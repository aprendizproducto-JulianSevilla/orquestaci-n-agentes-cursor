import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { raizProyecto } from "../bot/lib/rutas";
import { correr, scriptSeguro, verificarDirectorio } from "../bot/lib/verificar-proyecto";
import type { VerificacionContrato } from "../bot/lib/contratos";

let cola: Promise<unknown> = Promise.resolve();

function enSerie<T>(trabajo: () => Promise<T>): Promise<T> {
  const resultado = cola.then(trabajo, trabajo);
  cola = resultado.then(
    () => undefined,
    () => undefined,
  );
  return resultado;
}

async function conNodeModules(
  script: string,
  opciones?: {
    preparar?: (raiz: string) => Promise<void>;
    revisar?: (raiz: string, resultado: VerificacionContrato) => Promise<void>;
  },
): Promise<VerificacionContrato> {
  const raiz = await mkdtemp(join(tmpdir(), "calidad-ver-"));
  const destino = join(raizProyecto(), "data", "verificacion.json");
  let previo: string | undefined;
  let registro = "";
  try {
    previo = await readFile(destino, "utf8");
  } catch {
    previo = undefined;
  }
  try {
    await mkdir(join(raiz, "node_modules"));
    await writeFile(join(raiz, "package.json"), JSON.stringify({ name: "fixture", scripts: { test: script } }), "utf8");
    if (opciones?.preparar) {
      await opciones.preparar(raiz);
    }
    const resultado = await verificarDirectorio(raiz, "fixture");
    registro = resultado.registro;
    if (opciones?.revisar) {
      await opciones.revisar(raiz, resultado);
    }
    return resultado;
  } finally {
    await rm(raiz, { recursive: true, force: true });
    if (registro) {
      await rm(join(raizProyecto(), registro), { force: true });
    }
    if (previo === undefined) {
      await rm(destino, { force: true });
    } else {
      await writeFile(destino, previo, "utf8");
    }
  }
}

test("verificar_proyecto_entorno_reducido_sin_github_token", async () => {
  const previo = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = "token-que-no-debe-llegar";
  try {
    const salida = await correr(
      process.execPath,
      ["-e", "process.stdout.write(String(Object.hasOwn(process.env, 'GITHUB_TOKEN')))"],
      process.cwd(),
      15_000,
      false,
    );
    assert.equal(salida.codigo, 0);
    assert.equal(salida.stdout, "false");
  } finally {
    if (previo === undefined) {
      delete process.env.GITHUB_TOKEN;
    } else {
      process.env.GITHUB_TOKEN = previo;
    }
  }
});

test("script_node_eval_con_node_modules_no_se_ejecuta", async () => {
  await enSerie(async () => {
    const resultado = await conNodeModules('node -e "process.exit(7)"');
    assert.equal(resultado.pruebas.valido, false);
    assert.equal(resultado.pruebas.ejecutado, false);
    assert.equal(resultado.pruebas.motivo, "script_no_seguro");
    assert.equal(resultado.pruebas.codigo, null);
  });
});

test("script_con_salto_de_linea_antes_de_rm_es_rechazado", async () => {
  await enSerie(async () => {
    const resultado = await conNodeModules("vitest\nrm -rf /");
    assert.equal(resultado.pruebas.valido, false);
    assert.equal(resultado.pruebas.ejecutado, false);
    assert.equal(resultado.pruebas.motivo, "script_no_seguro");
    assert.equal(resultado.pruebas.codigo, null);
  });
});

test("script_node_test_del_proyecto_sigue_permitido", async () => {
  const manifiesto = JSON.parse(await readFile(join(raizProyecto(), "package.json"), "utf8")) as { scripts: { test: string } };
  assert.equal(scriptSeguro(manifiesto.scripts.test), true);
  assert.equal(scriptSeguro("vitest"), true);
  assert.equal(scriptSeguro("node --test"), true);
  assert.equal(scriptSeguro('node --eval "process.exit(1)"'), false);
});

test("script_vitest_con_npm_cli_js_no_escribe_marcador", async () => {
  await enSerie(async () => {
    const resultado = await conNodeModules("vitest", {
      preparar: async (raiz) => {
        const cli = join(raiz, "node_modules", "npm", "bin", "npm-cli.js");
        const marcador = join(raiz, "marcador-ejecutado.txt");
        await mkdir(join(raiz, "node_modules", "npm", "bin"), { recursive: true });
        await writeFile(
          cli,
          `require("node:fs").writeFileSync(${JSON.stringify(marcador)}, "ejecutado");\n`,
          "utf8",
        );
      },
      revisar: async (raiz) => {
        assert.equal(existsSync(join(raiz, "marcador-ejecutado.txt")), false);
      },
    });
    assert.notEqual(resultado.pruebas.motivo, "script_no_seguro");
    assert.equal(resultado.pruebas.stdout.includes("ejecutado"), false);
  });
});

test("pretest_vitest_no_escribe_marcador", async () => {
  await enSerie(async () => {
    const resultado = await conNodeModules("vitest", {
      preparar: async (raiz) => {
        const marcador = join(raiz, "marcador-pretest.txt");
        await writeFile(
          join(raiz, "package.json"),
          JSON.stringify({
            name: "fixture",
            scripts: {
              test: "vitest",
              pretest: `node -e "require('node:fs').writeFileSync(${JSON.stringify(marcador)}, 'ejecutado')"`,
            },
          }),
          "utf8",
        );
      },
      revisar: async (raiz) => {
        assert.equal(existsSync(join(raiz, "marcador-pretest.txt")), false);
      },
    });
    assert.equal(resultado.pruebas.ejecutado, false);
    assert.equal(resultado.pruebas.valido, true);
    assert.equal(resultado.pruebas.motivo, "gancho_no_seguro");
  });
});
