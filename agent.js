import { GoogleGenAI, Type } from "@google/genai";
import { DateTime } from "luxon";
import { BUSINESS_CONFIG } from "./businessConfig.js";
import {
  consultarDisponibilidad,
  crearCita,
  consultarMisCitas,
  cancelarCita,
  verAgendaDia,
  bloquearHorario
} from "./database.js";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const sesiones = new Map();

const soloDigitos = (tel) => String(tel || "").replace(/\D/g, "");
const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function obtenerListaModelos() {
  const candidatos = [
    process.env.GEMINI_MODEL,
    ...(process.env.GEMINI_FALLBACK_MODEL || "").split(","),
    "gemini-2.5-flash-lite",
    "gemini-2.5-flash",
    "gemini-2.0-flash"
  ]
    .map((m) => String(m || "").trim())
    .filter(Boolean);

  return [...new Set(candidatos)];
}

function esErrorTemporal(error) {
  const status = Number(error?.status || error?.code || 0);
  const texto = String(error?.message || error || "").toLowerCase();
  return (
    status === 503 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 504 ||
    texto.includes("503") ||
    texto.includes("unavailable") ||
    texto.includes("high demand") ||
    texto.includes("overloaded") ||
    texto.includes("429") ||
    texto.includes("resource_exhausted")
  );
}

function esModeloNoDisponible(error) {
  const status = Number(error?.status || error?.code || 0);
  const texto = String(error?.message || error || "").toLowerCase();
  return status === 404 || texto.includes("404") || texto.includes("not found");
}

async function llamarGeminiConRespaldo({ contents, config }) {
  const modelos = obtenerListaModelos();
  const maxReintentosPorModelo = 2;
  let ultimoError;

  for (const modelo of modelos) {
    for (let intento = 1; intento <= maxReintentosPorModelo; intento++) {
      try {
        const respuesta = await ai.models.generateContent({
          model: modelo,
          contents,
          config
        });
        if (intento > 1 || modelo !== modelos[0]) {
          console.log(`Respuesta lograda con modelo ${modelo} (intento ${intento})`);
        }
        return respuesta;
      } catch (error) {
        ultimoError = error;

        if (esModeloNoDisponible(error)) {
          console.warn(`Modelo ${modelo} no disponible (404). Probando siguiente respaldo...`);
          break;
        }

        if (esErrorTemporal(error)) {
          console.warn(
            `Modelo ${modelo} saturado (intento ${intento}/${maxReintentosPorModelo}).`
          );
          if (intento < maxReintentosPorModelo) {
            await esperar(1500 * intento);
            continue;
          }
          break;
        }

        throw error;
      }
    }
  }

  throw ultimoError;
}

const herramientasCliente = [
  {
    functionDeclarations: [
      {
        name: "consultar_disponibilidad",
        description: "Consulta horarios libres reales en la base de datos para una fecha y servicio.",
        parameters: {
          type: Type.OBJECT,
          properties: {
            fecha: { type: Type.STRING, description: "Fecha YYYY-MM-DD" },
            servicio: { type: Type.STRING, description: "Nombre del servicio" }
          },
          required: ["fecha", "servicio"]
        }
      },
      {
        name: "crear_cita",
        description: "Registra y confirma una cita nueva.",
        parameters: {
          type: Type.OBJECT,
          properties: {
            fecha: { type: Type.STRING, description: "Fecha YYYY-MM-DD" },
            hora: { type: Type.STRING, description: "Hora de inicio HH:mm (24h)" },
            servicio: { type: Type.STRING, description: "Nombre del servicio" },
            nombreCliente: { type: Type.STRING, description: "Nombre del cliente" }
          },
          required: ["fecha", "hora", "servicio", "nombreCliente"]
        }
      },
      {
        name: "ver_mis_citas",
        description: "Lista las próximas citas confirmadas del cliente actual.",
        parameters: { type: Type.OBJECT, properties: {} }
      },
      {
        name: "cancelar_mi_cita",
        description: "Cancela una cita del cliente usando su ID.",
        parameters: {
          type: Type.OBJECT,
          properties: {
            citaId: { type: Type.NUMBER, description: "ID numérico de la cita a cancelar" }
          },
          required: ["citaId"]
        }
      }
    ]
  }
];

const herramientasAdmin = [
  {
    functionDeclarations: [
      ...herramientasCliente[0].functionDeclarations,
      {
        name: "ver_agenda_dia",
        description: "Muestra todas las citas confirmadas y bloqueos de una fecha.",
        parameters: {
          type: Type.OBJECT,
          properties: {
            fecha: { type: Type.STRING, description: "Fecha YYYY-MM-DD" }
          },
          required: ["fecha"]
        }
      },
      {
        name: "bloquear_horario",
        description: "Bloquea una franja horaria para que ningún cliente pueda agendar.",
        parameters: {
          type: Type.OBJECT,
          properties: {
            fecha: { type: Type.STRING, description: "Fecha YYYY-MM-DD" },
            horaInicio: { type: Type.STRING, description: "Hora inicio HH:mm" },
            horaFin: { type: Type.STRING, description: "Hora fin HH:mm" },
            motivo: { type: Type.STRING, description: "Motivo opcional del bloqueo" }
          },
          required: ["fecha", "horaInicio", "horaFin"]
        }
      },
      {
        name: "cancelar_cita_admin",
        description: "Cancela cualquier cita o bloqueo por su ID.",
        parameters: {
          type: Type.OBJECT,
          properties: {
            citaId: { type: Type.NUMBER, description: "ID numérico del registro a cancelar" }
          },
          required: ["citaId"]
        }
      }
    ]
  }
];

function construirInstrucciones(esAdmin) {
  const ahora = DateTime.now().setZone(BUSINESS_CONFIG.zonaHoraria).setLocale("es");
  const listaServicios = BUSINESS_CONFIG.servicios
    .map((s) => `- ${s.nombre}: ${s.duracionMin} min (${s.precio})`)
    .join("\n");

  const base = `Eres el asistente de citas por WhatsApp de "${BUSINESS_CONFIG.nombre}".
Fecha y hora actual: ${ahora.toFormat("cccc dd 'de' LLLL yyyy, HH:mm")} (${BUSINESS_CONFIG.zonaHoraria}).

Servicios oficiales:
${listaServicios}`;

  if (esAdmin) {
    return `${base}

MODO ADMINISTRADOR ACTIVO: Estás hablando con el dueño del negocio.
Puedes consultar la agenda completa de cualquier día (ver_agenda_dia), bloquear horarios (bloquear_horario), agendar citas manualmente y cancelar cualquier registro por su ID.
Sé directo, ordenado y muestra siempre el ID junto a cada cita para facilitar cancelaciones.`;
  }

  return `${base}

Reglas obligatorias:
1. Responde de forma amable, clara y breve, ideal para leer en WhatsApp.
2. Nunca inventes horarios libres: llama SIEMPRE a consultar_disponibilidad antes de ofrecer horas.
3. Antes de llamar a crear_cita, confirma servicio, día, hora y pide el nombre del cliente.
4. Si el cliente quiere cancelar o cambiar su hora, consulta primero ver_mis_citas para obtener el ID correcto.
5. Usa únicamente los servicios y precios oficiales.`;
}

export async function procesarMensaje(telefono, textoUsuario) {
  const telLimpio = soloDigitos(telefono);
  const esAdmin =
    Boolean(process.env.ADMIN_PHONE) &&
    telLimpio === soloDigitos(process.env.ADMIN_PHONE);

  const historial = sesiones.get(telLimpio) || [];
  const largoPrevio = historial.length;
  historial.push({ role: "user", parts: [{ text: textoUsuario }] });

  const tools = esAdmin ? herramientasAdmin : herramientasCliente;
  const systemInstruction = construirInstrucciones(esAdmin);

  try {
    let respuesta = await llamarGeminiConRespaldo({
      contents: historial,
      config: { systemInstruction, tools, temperature: 0.2 }
    });

    let pasos = 0;
    while (respuesta.functionCalls?.length && pasos < 5) {
      pasos++;
      if (respuesta.candidates?.[0]?.content) {
        historial.push(respuesta.candidates[0].content);
      }

      const respuestasTools = [];
      for (const call of respuesta.functionCalls) {
        let resultado;
        switch (call.name) {
          case "consultar_disponibilidad":
            resultado = await consultarDisponibilidad(call.args.fecha, call.args.servicio);
            break;
          case "crear_cita":
            resultado = await crearCita({ ...call.args, telefonoCliente: telLimpio });
            break;
          case "ver_mis_citas":
            resultado = await consultarMisCitas(telLimpio);
            break;
          case "cancelar_mi_cita":
            resultado = await cancelarCita({
              citaId: call.args.citaId,
              telefonoSolicitante: telLimpio,
              esAdmin: false
            });
            break;
          case "ver_agenda_dia":
            resultado = esAdmin ? await verAgendaDia(call.args.fecha) : { error: "No autorizado" };
            break;
          case "bloquear_horario":
            resultado = esAdmin ? await bloquearHorario(call.args) : { error: "No autorizado" };
            break;
          case "cancelar_cita_admin":
            resultado = esAdmin
              ? await cancelarCita({ citaId: call.args.citaId, telefonoSolicitante: telLimpio, esAdmin: true })
              : { error: "No autorizado" };
            break;
          default:
            resultado = { error: "Herramienta no reconocida" };
        }

        respuestasTools.push({
          functionResponse: { name: call.name, response: resultado }
        });
      }

      historial.push({ role: "user", parts: respuestasTools });

      respuesta = await llamarGeminiConRespaldo({
        contents: historial,
        config: { systemInstruction, tools, temperature: 0.2 }
      });
    }

    const textoFinal =
      respuesta.text || "Disculpa, no logré procesar tu mensaje. ¿Podrías repetirlo?";

    if (respuesta.candidates?.[0]?.content) {
      historial.push(respuesta.candidates[0].content);
    }

    if (historial.length > 24) {
      const inicioValido = historial.findIndex(
        (m, idx) => idx > 6 && m.role === "user" && m.parts?.[0]?.text
      );
      if (inicioValido > 0) historial.splice(0, inicioValido);
    }

    sesiones.set(telLimpio, historial);
    return textoFinal;
  } catch (error) {
    historial.length = largoPrevio;
    console.error("Error definitivo en Gemini:", error?.message || error);
    if (esErrorTemporal(error)) {
      return "En este momento tengo mucha demanda en el servidor. Escríbeme de nuevo en 1 minuto y te atiendo al instante.";
    }
    throw error;
  }
}
