import { createClient } from "@supabase/supabase-js";
import { DateTime } from "luxon";
import { BUSINESS_CONFIG } from "./businessConfig.js";

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
);

function buscarServicio(nombre) {
  const limpio = String(nombre || "").trim().toLowerCase();
  return (
    BUSINESS_CONFIG.servicios.find((s) => s.nombre.toLowerCase() === limpio) ||
    BUSINESS_CONFIG.servicios.find((s) => s.nombre.toLowerCase().includes(limpio)) ||
    { nombre: nombre || "Servicio Estándar", duracionMin: 30, precio: "A confirmar" }
  );
}

export async function consultarDisponibilidad(fechaISO, nombreServicio) {
  const zone = BUSINESS_CONFIG.zonaHoraria;
  const dia = DateTime.fromISO(fechaISO, { zone });

  if (!dia.isValid) {
    return { error: "Fecha inválida. Usa formato YYYY-MM-DD." };
  }

  const jornada = BUSINESS_CONFIG.horarios[dia.weekday];
  if (!jornada) {
    return { fecha: fechaISO, horarios_libres: [], mensaje: "El negocio está cerrado ese día." };
  }

  const servicioObj = buscarServicio(nombreServicio);
  const duracion = servicioObj.duracionMin;

  const [hIni, mIni] = jornada.inicio.split(":").map(Number);
  const [hFin, mFin] = jornada.fin.split(":").map(Number);
  const apertura = dia.set({ hour: hIni, minute: mIni, second: 0, millisecond: 0 });
  const cierre = dia.set({ hour: hFin, minute: mFin, second: 0, millisecond: 0 });

  const { data, error } = await supabase
    .from("citas")
    .select("hora_inicio, hora_fin")
    .eq("fecha", fechaISO)
    .in("estado", ["confirmada", "bloqueada"]);

  if (error) {
    return { error: `Error leyendo agenda: ${error.message}` };
  }

  const ocupados = (data || []).map((c) => ({
    start: DateTime.fromISO(`${fechaISO}T${c.hora_inicio}`, { zone }),
    end: DateTime.fromISO(`${fechaISO}T${c.hora_fin}`, { zone })
  }));

  const ahora = DateTime.now().setZone(zone);
  const libres = [];

  for (
    let cursor = apertura;
    cursor.plus({ minutes: duracion }) <= cierre;
    cursor = cursor.plus({ minutes: BUSINESS_CONFIG.intervaloMinutos })
  ) {
    const finBloque = cursor.plus({ minutes: duracion });
    const esPasado = cursor <= ahora.plus({ minutes: 15 });
    const hayChoque = ocupados.some((o) => cursor < o.end && finBloque > o.start);

    if (!esPasado && !hayChoque) {
      libres.push(cursor.toFormat("HH:mm"));
    }
  }

  return {
    fecha: fechaISO,
    servicio: servicioObj.nombre,
    duracionMin: duracion,
    horarios_libres: libres
  };
}

export async function crearCita({ fecha, hora, servicio, nombreCliente, telefonoCliente }) {
  const zone = BUSINESS_CONFIG.zonaHoraria;
  const servicioObj = buscarServicio(servicio);
  const inicio = DateTime.fromISO(`${fecha}T${hora}`, { zone });

  if (!inicio.isValid) {
    return { confirmada: false, motivo: "Fecha u hora inválida." };
  }

  const jornada = BUSINESS_CONFIG.horarios[inicio.weekday];
  if (!jornada) {
    return { confirmada: false, motivo: "El negocio está cerrado ese día." };
  }

  const [hIni, mIni] = jornada.inicio.split(":").map(Number);
  const [hFin, mFin] = jornada.fin.split(":").map(Number);
  const apertura = inicio.set({ hour: hIni, minute: mIni, second: 0, millisecond: 0 });
  const cierre = inicio.set({ hour: hFin, minute: mFin, second: 0, millisecond: 0 });
  const fin = inicio.plus({ minutes: servicioObj.duracionMin });

  if (inicio < apertura || fin > cierre) {
    return { confirmada: false, motivo: `Fuera de horario de atención (${jornada.inicio} a ${jornada.fin}).` };
  }

  if (inicio <= DateTime.now().setZone(zone)) {
    return { confirmada: false, motivo: "No se puede agendar en un horario que ya pasó." };
  }

  const { data: existentes, error: errCheck } = await supabase
    .from("citas")
    .select("hora_inicio, hora_fin")
    .eq("fecha", fecha)
    .in("estado", ["confirmada", "bloqueada"]);

  if (errCheck) {
    return { confirmada: false, motivo: `Error validando disponibilidad: ${errCheck.message}` };
  }

  const hayChoque = (existentes || []).some((c) => {
    const start = DateTime.fromISO(`${fecha}T${c.hora_inicio}`, { zone });
    const end = DateTime.fromISO(`${fecha}T${c.hora_fin}`, { zone });
    return inicio < end && fin > start;
  });

  if (hayChoque) {
    return { confirmada: false, motivo: "Ese horario acaba de ocuparse. Ofrece otra hora libre." };
  }

  const { data, error } = await supabase
    .from("citas")
    .insert({
      fecha,
      hora_inicio: inicio.toFormat("HH:mm:ss"),
      hora_fin: fin.toFormat("HH:mm:ss"),
      servicio: servicioObj.nombre,
      nombre_cliente: nombreCliente,
      telefono_cliente: telefonoCliente,
      estado: "confirmada"
    })
    .select("id")
    .single();

  if (error) {
    return { confirmada: false, motivo: `No se pudo guardar la cita: ${error.message}` };
  }

  return {
    confirmada: true,
    citaId: data.id,
    fecha,
    hora: inicio.toFormat("HH:mm"),
    servicio: servicioObj.nombre,
    nombreCliente
  };
}

export async function consultarMisCitas(telefonoCliente) {
  const hoy = DateTime.now().setZone(BUSINESS_CONFIG.zonaHoraria).toISODate();
  const { data, error } = await supabase
    .from("citas")
    .select("id, fecha, hora_inicio, servicio, nombre_cliente")
    .eq("telefono_cliente", telefonoCliente)
    .eq("estado", "confirmada")
    .gte("fecha", hoy)
    .order("fecha", { ascending: true })
    .order("hora_inicio", { ascending: true });

  if (error) return { error: error.message };
  return { citas: data || [] };
}

export async function cancelarCita({ citaId, telefonoSolicitante, esAdmin }) {
  const { data: cita, error: errGet } = await supabase
    .from("citas")
    .select("id, telefono_cliente, fecha, hora_inicio, nombre_cliente, estado")
    .eq("id", citaId)
    .single();

  if (errGet || !cita) {
    return { cancelada: false, motivo: "No se encontró una cita con ese ID." };
  }

  if (!esAdmin && cita.telefono_cliente !== telefonoSolicitante) {
    return { cancelada: false, motivo: "No tienes permiso para cancelar esa cita." };
  }

  const { error } = await supabase
    .from("citas")
    .update({ estado: "cancelada" })
    .eq("id", citaId);

  if (error) return { cancelada: false, motivo: error.message };

  return {
    cancelada: true,
    citaId: cita.id,
    fecha: cita.fecha,
    hora: cita.hora_inicio.slice(0, 5),
    nombreCliente: cita.nombre_cliente
  };
}

export async function verAgendaDia(fechaISO) {
  const { data, error } = await supabase
    .from("citas")
    .select("id, hora_inicio, hora_fin, servicio, nombre_cliente, telefono_cliente, estado")
    .eq("fecha", fechaISO)
    .in("estado", ["confirmada", "bloqueada"])
    .order("hora_inicio", { ascending: true });

  if (error) return { error: error.message };
  return { fecha: fechaISO, registros: data || [] };
}

export async function bloquearHorario({ fecha, horaInicio, horaFin, motivo }) {
  const zone = BUSINESS_CONFIG.zonaHoraria;
  const inicio = DateTime.fromISO(`${fecha}T${horaInicio}`, { zone });
  const fin = DateTime.fromISO(`${fecha}T${horaFin}`, { zone });

  if (!inicio.isValid || !fin.isValid || fin <= inicio) {
    return { bloqueado: false, motivo: "Rango de fecha u hora inválido." };
  }

  const { data, error } = await supabase
    .from("citas")
    .insert({
      fecha,
      hora_inicio: inicio.toFormat("HH:mm:ss"),
      hora_fin: fin.toFormat("HH:mm:ss"),
      servicio: motivo || "BLOQUEO DE HORARIO",
      nombre_cliente: "Administrador",
      telefono_cliente: process.env.ADMIN_PHONE || "admin",
      estado: "bloqueada"
    })
    .select("id")
    .single();

  if (error) return { bloqueado: false, motivo: error.message };

  return {
    bloqueado: true,
    id: data.id,
    fecha,
    desde: inicio.toFormat("HH:mm"),
    hasta: fin.toFormat("HH:mm"),
    motivo: motivo || "BLOQUEO DE HORARIO"
  };
}
