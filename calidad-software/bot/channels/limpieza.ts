import { timingSafeEqual } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineChannel, GET, POST } from "@grok/agent-sdk/channels";
import * as z from "zod/v4";
import { instantaneaSchema, planDuplicadosSchema, resultadoRunsSchema } from "../lib/contratos";
import { aplicarDuplicados, planDuplicados } from "../lib/eliminar-duplicados";
import { eliminarRuns } from "../lib/eliminar-runs";
import { metricasActuales } from "../lib/metricas";
import { leerAnalisis, leerHistorial, leerVerificacion } from "../lib/persistencia";

const sessionsDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../.agent-serve/calidad-software/sessions",
);

export const ID_SESION = /^ses_[a-z0-9]+$/;

function secretoIgual(presentado: string, esperado: string): boolean {
  const izquierdo = Buffer.from(presentado);
  const derecho = Buffer.from(esperado);
  if (izquierdo.length !== derecho.length) {
    return false;
  }
  return timingSafeEqual(izquierdo, derecho);
}

export function autorizarLimpieza(request: Request): Response | undefined {
  const esperado = process.env.CALIDAD_LIMPIEZA_TOKEN ?? "";
  const encabezado = request.headers.get("authorization") ?? "";
  const coincidencia = /^Bearer (\S+)$/.exec(encabezado);
  if (!esperado || !coincidencia) {
    return Response.json({ error: "falta_credencial" }, { status: 401 });
  }
  if (!secretoIgual(coincidencia[1] ?? "", esperado)) {
    return Response.json({ error: "credencial_invalida" }, { status: 403 });
  }
  return undefined;
}

export async function atenderEliminarRuns(request: Request, ids: readonly string[], dir: string = sessionsDir): Promise<Response> {
  const denegado = autorizarLimpieza(request);
  if (denegado) {
    return denegado;
  }
  const rechazados = ids.filter((id) => !ID_SESION.test(id));
  if (rechazados.length > 0) {
    return Response.json({ error: "id_invalido", rechazados }, { status: 400 });
  }
  const resultado = resultadoRunsSchema.parse(await eliminarRuns(dir, [...ids]));
  return Response.json(resultado);
}

export default defineChannel({
  routes: [
    GET("/plan", {
      querySchema: z.object({}),
      async handler(request) {
        const denegado = autorizarLimpieza(request);
        if (denegado) {
          return denegado;
        }
        const plan = planDuplicadosSchema.parse(await planDuplicados(sessionsDir));
        return Response.json(plan);
      },
    }),
    POST("/eliminar", {
      bodySchema: z.object({}),
      async handler(request) {
        const denegado = autorizarLimpieza(request);
        if (denegado) {
          return denegado;
        }
        const resultado = await aplicarDuplicados(sessionsDir);
        return Response.json({
          borrados: resultado.borrados,
          conservados: resultado.conservar.map((sesion) => sesion.id),
        });
      },
    }),
    GET("/metricas", {
      querySchema: z.object({}),
      async handler(request) {
        const denegado = autorizarLimpieza(request);
        if (denegado) {
          return denegado;
        }
        return Response.json(await metricasActuales(sessionsDir));
      },
    }),
    GET("/duplicados-codigo", {
      querySchema: z.object({}),
      async handler(request) {
        const denegado = autorizarLimpieza(request);
        if (denegado) {
          return denegado;
        }
        return Response.json(await leerAnalisis());
      },
    }),
    GET("/verificacion", {
      querySchema: z.object({}),
      async handler(request) {
        const denegado = autorizarLimpieza(request);
        if (denegado) {
          return denegado;
        }
        return Response.json(await leerVerificacion());
      },
    }),
    GET("/historial", {
      querySchema: z.object({}),
      async handler(request) {
        const denegado = autorizarLimpieza(request);
        if (denegado) {
          return denegado;
        }
        return Response.json(await leerHistorial());
      },
    }),
    POST("/instantanea", {
      bodySchema: instantaneaSchema,
      async handler(request, { body }) {
        const denegado = autorizarLimpieza(request);
        if (denegado) {
          return denegado;
        }
        return Response.json(await metricasActuales(sessionsDir, body));
      },
    }),
    POST("/eliminar-runs", {
      bodySchema: z.object({
        ids: z.array(z.string().regex(ID_SESION)).max(500),
      }),
      async handler(request, { body }) {
        return atenderEliminarRuns(request, body.ids);
      },
    }),
  ],
});
