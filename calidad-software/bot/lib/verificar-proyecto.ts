import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { verificacionSchema, type VerificacionContrato } from "./contratos";
import { redactar } from "./clon-temporal";
import { guardarVerificacion } from "./persistencia";
import { raizProyecto } from "./rutas";

const TOPE = 8000;

type Salida = { codigo: number | null; agotado: boolean; stdout: string; stderr: string };

function recortar(texto: string): string {
  const limpio = redactar(texto);
  return limpio.length > TOPE ? `${limpio.slice(0, TOPE)}\n[salida truncada]` : limpio;
}

function entornoReducido(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const nombre of ["PATH", "Path", "NODE_ENV", "HOME", "USERPROFILE", "TEMP", "TMP"]) {
    const valor = process.env[nombre];
    if (valor !== undefined && valor !== "") {
      env[nombre] = valor;
    }
  }
  env.CI = "true";
  env.FORCE_COLOR = "0";
  env.NPM_CONFIG_FUND = "false";
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

export function correr(bin: string, args: string[], cwd: string, timeoutMs: number, shell: boolean): Promise<Salida> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, {
      cwd,
      shell,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: entornoReducido(),
    });
    let stdout = "";
    let stderr = "";
    const tomar = (actual: string, chunk: string) => (actual + chunk).slice(-12_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout = tomar(stdout, chunk);
    });
    child.stderr.on("data", (chunk: string) => {
      stderr = tomar(stderr, chunk);
    });
    let agotado = false;
    const timer = setTimeout(() => {
      agotado = true;
      child.kill();
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ codigo: 1, agotado, stdout: recortar(stdout), stderr: recortar(`${stderr}\n${error.message}`) });
    });
    child.on("close", (codigo) => {
      clearTimeout(timer);
      resolve({ codigo, agotado, stdout: recortar(stdout), stderr: recortar(stderr) });
    });
  });
}

function scriptsDe(valor: unknown): Record<string, string> {
  if (!valor || typeof valor !== "object") return {};
  const scripts = (valor as { scripts?: unknown }).scripts;
  if (!scripts || typeof scripts !== "object") return {};
  const resultado: Record<string, string> = {};
  for (const [nombre, script] of Object.entries(scripts)) {
    if (typeof script === "string") {
      resultado[nombre] = script.trim();
    }
  }
  return resultado;
}

function ganchosSeguros(scripts: Record<string, string>): boolean {
  for (const nombre of ["pretest", "posttest"]) {
    const gancho = scripts[nombre] ?? "";
    if (gancho && !scriptSeguro(gancho)) {
      return false;
    }
  }
  return true;
}

function partirComando(script: string): { comando: string; args: string[] } | undefined {
  const partes: string[] = [];
  for (const coincidencia of script.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) {
    partes.push(coincidencia[1] ?? coincidencia[2] ?? coincidencia[3] ?? "");
  }
  const comando = partes[0];
  if (!comando) {
    return undefined;
  }
  return { comando, args: partes.slice(1) };
}

function moduloDelBinario(raiz: string, nombre: string): string | undefined {
  const manifiesto = join(raiz, "node_modules", nombre, "package.json");
  if (!existsSync(manifiesto)) {
    return undefined;
  }
  try {
    const json = JSON.parse(readFileSync(manifiesto, "utf8")) as { bin?: string | Record<string, string> };
    const bin = json.bin;
    const relativo = typeof bin === "string" ? bin : bin?.[nombre];
    if (!relativo) {
      return undefined;
    }
    const absoluto = join(raiz, "node_modules", nombre, relativo);
    return existsSync(absoluto) ? absoluto : undefined;
  } catch {
    return undefined;
  }
}

function resolverEjecutable(raiz: string, comando: string): { bin: string; prefijo: string[] } | undefined {
  if (/^node(?:\.exe)?$/i.test(comando)) {
    return { bin: process.execPath, prefijo: [] };
  }
  const nombre = comando.replace(/^.*[/\\]/, "").replace(/\.cmd$/i, "");
  const directorio = join(raiz, "node_modules", ".bin");
  const exe = join(directorio, process.platform === "win32" ? `${nombre}.exe` : nombre);
  if (process.platform !== "win32" && existsSync(exe)) {
    return { bin: exe, prefijo: [] };
  }
  if (process.platform === "win32" && existsSync(exe)) {
    return { bin: exe, prefijo: [] };
  }
  const declarado = existsSync(join(directorio, nombre)) || existsSync(join(directorio, `${nombre}.cmd`));
  if (!declarado && !existsSync(join(raiz, "node_modules", nombre))) {
    return undefined;
  }
  const js = moduloDelBinario(raiz, nombre);
  return js ? { bin: process.execPath, prefijo: [js] } : undefined;
}

const METACARACTER = /[\n\r;&|`$><]/;
const EVAL_NODE = /(?:^|[\s;&|])node(?:\.exe)?\b[^\n\r]*?(?:\s-e(?:\s|"|'|=|$)|(?:\s|^)--eval(?:\s|"|'|=|$))/i;
const COMANDO_DESTRUCTIVO = /(?:^|[\s;&|])(?:rm|del|format|shutdown)\b/i;
const RUNNER_DIRECTO = /^(?:vitest|jest|mocha|tsc)(?:\s+\S+)*$/;
const NODE_TEST = /^node(?:\.exe)?(?:\s+(?:--(?!eval(?:\s|=|$))[\w.-]+(?:=\S+)?|(?:\.\.?\/|[\w@])[\w./@+-]*\.(?:mjs|cjs|js)))*\s+--test(?:\s+\S+)*$/;

export function scriptSeguro(script: string): boolean {
  if (METACARACTER.test(script) || EVAL_NODE.test(script) || COMANDO_DESTRUCTIVO.test(script)) {
    return false;
  }
  return RUNNER_DIRECTO.test(script) || NODE_TEST.test(script);
}

function cliNpm(): string | undefined {
  const cli = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  return existsSync(cli) ? cli : undefined;
}

export async function verificarDirectorio(raiz: string, origen: string): Promise<VerificacionContrato> {
  let manifiesto = "";
  try {
    manifiesto = await readFile(join(raiz, "package.json"), "utf8");
  } catch {
    manifiesto = "";
  }
  let scripts: Record<string, string> = {};
  if (manifiesto) {
    try {
      scripts = scriptsDe(JSON.parse(manifiesto) as unknown);
    } catch {
      scripts = {};
    }
  }
  const script = scripts.test ?? "";
  const placeholder = /no test specified/i.test(script);
  const existe = script.length > 0 && !placeholder;
  const valido = existe && scriptSeguro(script);
  const tsconfig = existsSync(join(raiz, "tsconfig.json"));
  const tscJs = join(raiz, "node_modules", "typescript", "lib", "tsc.js");
  let compilacion: VerificacionContrato["compilacion"] = {
    soportado: tsconfig,
    ejecutado: false,
    codigo: null,
    agotado: false,
    stdout: "",
    stderr: "",
    motivo: tsconfig ? "" : "sin_tsconfig",
  };
  if (tsconfig && existsSync(tscJs)) {
    const corrida = await correr(process.execPath, [tscJs, "--noEmit", "--pretty", "false", "--incremental", "false"], raiz, 45_000, false);
    compilacion = {
      soportado: true,
      ejecutado: true,
      codigo: corrida.codigo,
      agotado: corrida.agotado,
      stdout: corrida.stdout,
      stderr: corrida.stderr,
      motivo: corrida.agotado ? "tiempo_agotado" : "",
    };
  } else if (tsconfig) {
    compilacion = { ...compilacion, motivo: "typescript_no_instalado" };
  }
  let pruebas: VerificacionContrato["pruebas"] = {
    existe,
    valido,
    script,
    ejecutado: false,
    codigo: null,
    agotado: false,
    stdout: "",
    stderr: "",
    motivo: existe ? (valido ? "" : "script_no_seguro") : "sin_script",
  };
  const partido = valido ? partirComando(script) : undefined;
  const ejecutable = partido ? resolverEjecutable(raiz, partido.comando) : undefined;
  const hayDependencias = existsSync(join(raiz, "node_modules"));
  if (valido && hayDependencias && ejecutable && partido) {
    const corrida = await correr(ejecutable.bin, [...ejecutable.prefijo, ...partido.args], raiz, 60_000, false);
    pruebas = {
      ...pruebas,
      ejecutado: true,
      codigo: corrida.codigo,
      agotado: corrida.agotado,
      stdout: corrida.stdout,
      stderr: corrida.stderr,
      motivo: corrida.agotado ? "tiempo_agotado" : "",
    };
  } else if (valido && hayDependencias && !ganchosSeguros(scripts)) {
    pruebas = { ...pruebas, motivo: "gancho_no_seguro" };
  } else if (valido && hayDependencias) {
    const cli = cliNpm();
    if (!cli) {
      pruebas = { ...pruebas, motivo: "npm_no_disponible" };
    } else {
      const corrida = await correr(process.execPath, [cli, "test", "--ignore-scripts", "--if-present", "--silent"], raiz, 60_000, false);
      pruebas = {
        ...pruebas,
        ejecutado: true,
        codigo: corrida.codigo,
        agotado: corrida.agotado,
        stdout: corrida.stdout,
        stderr: corrida.stderr,
        motivo: corrida.agotado ? "tiempo_agotado" : "",
      };
    }
  } else if (valido) {
    pruebas = { ...pruebas, motivo: "dependencias_no_instaladas" };
  }
  const id = `ver_${Date.now().toString(36)}`;
  const registro = join("sandbox", "verificaciones", `${id}.log`).replace(/\\/g, "/");
  const absoluto = join(raizProyecto(), registro);
  await mkdir(dirname(absoluto), { recursive: true });
  await writeFile(
    absoluto,
    [`origen: ${origen}`, `compilacion: ${compilacion.codigo ?? compilacion.motivo}`, compilacion.stdout, compilacion.stderr, `pruebas: ${pruebas.codigo ?? pruebas.motivo}`, pruebas.stdout, pruebas.stderr].join("\n"),
    "utf8",
  );
  return guardarVerificacion(
    verificacionSchema.parse({
      pendiente: false,
      origen,
      actualizadoEn: new Date().toISOString(),
      registro,
      compilacion,
      pruebas,
    }),
  );
}
