import { isAbsolute, relative, resolve, sep } from "node:path";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

export function raizProyecto(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "../..");
}

export function estaEnGit(ruta: string): boolean {
  return ruta.replace(/\\/g, "/").split("/").some((parte) => parte === ".git");
}

export function esSecreto(ruta: string): boolean {
  const base = ruta.replace(/\\/g, "/").split("/").pop() ?? ruta;
  return (
    estaEnGit(ruta) ||
    base === "credentials.json" ||
    base === "id_rsa" ||
    base === "id_ed25519" ||
    base === "id_ecdsa" ||
    base === "secrets.json" ||
    base === "secrets.yaml" ||
    base === "secrets.yml" ||
    base === "token.json" ||
    base === ".npmrc" ||
    base.startsWith(".env") ||
    base.endsWith(".pem") ||
    base.endsWith(".key")
  );
}

export function rutaDentro(raiz: string, relativo: string): string | undefined {
  if (!relativo || relativo.includes("\0")) {
    return undefined;
  }
  const base = resolve(raiz);
  const full = resolve(base, relativo);
  const rel = relative(base, full);
  if (rel === "" || rel.startsWith("..") || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return undefined;
  }
  return full;
}
