import { parseGitHubPrContinuationKey } from "@grok/agent-sdk/channels/github";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { escribirAtomico, leerJson } from "../lib/persistencia";

const ARCHIVO = "dictamenes-publicados.json";
const colas = new Map<string, Promise<void>>();

function claveDe(owner: string, repo: string, pull: number): string {
  return `${owner}/${repo}#${pull}`;
}

function marcasDe(valor: unknown): Record<string, string> {
  if (!valor || typeof valor !== "object" || Array.isArray(valor)) {
    return {};
  }
  const marcas: Record<string, string> = {};
  for (const [clave, marca] of Object.entries(valor)) {
    if (typeof marca === "string") {
      marcas[clave] = marca;
    }
  }
  return marcas;
}

async function encolar<T>(clave: string, trabajo: () => Promise<T>): Promise<T> {
  const previa = colas.get(clave) ?? Promise.resolve();
  let soltar: () => void = () => undefined;
  const turno = new Promise<void>((resolve) => {
    soltar = resolve;
  });
  colas.set(
    clave,
    previa.then(() => turno),
  );
  await previa;
  try {
    return await trabajo();
  } finally {
    soltar();
  }
}

async function reclamar(owner: string, repo: string, pull: number): Promise<boolean> {
  const clave = claveDe(owner, repo, pull);
  return encolar(clave, async () => {
    const marcas = marcasDe(await leerJson(ARCHIVO));
    if (Object.prototype.hasOwnProperty.call(marcas, clave)) {
      return false;
    }
    marcas[clave] = new Date().toISOString();
    await escribirAtomico(ARCHIVO, marcas);
    return true;
  });
}

function errorAmbiguo(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return true;
  }
  const estado = "status" in error ? Number(error.status) : Number.NaN;
  if (estado === 408 || estado === 429 || (estado >= 500 && estado < 600)) {
    return true;
  }
  if (estado >= 400 && estado < 500) {
    return false;
  }
  const codigo = "code" in error ? String(error.code) : "";
  if (/^(?:ETIMEDOUT|ECONNRESET|ECONNABORTED|EAI_AGAIN|ENOTFOUND|EPIPE|UND_ERR_)/.test(codigo)) {
    return true;
  }
  const mensaje = error instanceof Error ? error.message : "";
  return /timeout|timed out|socket hang up|network|fetch failed|aborted/i.test(mensaje);
}

function cuerpoDeReview(review: unknown): string {
  if (!review || typeof review !== "object" || !("body" in review)) {
    return "";
  }
  return typeof review.body === "string" ? review.body : "";
}

function dictamenYaPublicado(respuesta: unknown, summary: string): boolean {
  const lista = Array.isArray(respuesta)
    ? respuesta
    : respuesta && typeof respuesta === "object" && "data" in respuesta && Array.isArray(respuesta.data)
      ? respuesta.data
      : [];
  return lista.some((review) => cuerpoDeReview(review) === summary);
}

async function liberar(owner: string, repo: string, pull: number): Promise<void> {
  const clave = claveDe(owner, repo, pull);
  await encolar(clave, async () => {
    const marcas = marcasDe(await leerJson(ARCHIVO));
    delete marcas[clave];
    await escribirAtomico(ARCHIVO, marcas);
  });
}

export default defineTool({
  description:
    "Publica el dictamen en el pull request de esta sesión. Llámalo una sola vez, y solo en una sesión de pull request. pass aprueba. pass_with_risks y fail piden cambios.",
  effect: "write",
  dryRunResult: ({ verdict }) => ({ posted: false, reason: "dry_run", verdict }),
  inputSchema: z.object({
    verdict: z.enum(["pass", "pass_with_risks", "fail"]),
    summary: z.string().min(1),
  }),
  async execute({ verdict, summary }, ctx) {
    if (ctx.session.purpose === "eval") {
      return { posted: false, reason: "eval", verdict };
    }
    const ref = parseGitHubPrContinuationKey(ctx.session.continuationKey ?? "");
    if (ref === undefined) {
      return { posted: false, reason: "no_pull_request", verdict };
    }
    const reclamado = await reclamar(ref.owner, ref.repo, ref.number);
    if (!reclamado) {
      return { posted: false, motivo: "ya_publicado" };
    }
    const event = verdict === "pass" ? "APPROVE" : "REQUEST_CHANGES";
    try {
      const octokit = await ctx.host.github.getOctokit(
        ref.host === undefined ? undefined : { host: ref.host },
      );
      const listar = octokit.rest.pulls.listReviews;
      if (typeof listar === "function") {
        const existentes = await listar({
          owner: ref.owner,
          repo: ref.repo,
          pull_number: ref.number,
          per_page: 100,
        });
        if (dictamenYaPublicado(existentes, summary)) {
          return { posted: false, motivo: "ya_publicado", verdict, event };
        }
      }
      await octokit.rest.pulls.createReview({
        owner: ref.owner,
        repo: ref.repo,
        pull_number: ref.number,
        event,
        body: summary,
      });
    } catch (error) {
      if (!errorAmbiguo(error)) {
        await liberar(ref.owner, ref.repo, ref.number);
      }
      throw error;
    }
    return {
      posted: true,
      verdict,
      event,
      pr: `${ref.owner}/${ref.repo}#${ref.number}`,
    };
  },
});
