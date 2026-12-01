export const BUSINESS_CONFIG = {
  nombre: "Quiubopues Barbería Spa",
  zonaHoraria: "America/Santiago",
  intervaloMinutos: 30,
  // 1 = Lunes ... 7 = Domingo (null = cerrado)
  horarios: {
    1: { inicio: "09:00", fin: "19:00" },
    2: { inicio: "09:00", fin: "19:00" },
    3: { inicio: "09:00", fin: "19:00" },
    4: { inicio: "09:00", fin: "19:00" },
    5: { inicio: "09:00", fin: "19:00" },
    6: { inicio: "10:00", fin: "15:00" },
    7: null
  },
  servicios: [
    { nombre: "Servicio Estándar", duracionMin: 30, precio: "$10.000" },
    { nombre: "Servicio Completo", duracionMin: 60, precio: "$18.000" }
  ]
};
