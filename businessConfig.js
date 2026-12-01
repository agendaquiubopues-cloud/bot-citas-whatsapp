export const BUSINESS_CONFIG = {
  nombre: "Quiubopues Barbería Spa",
  zonaHoraria: "America/Santiago",
  intervaloMinutos: 30,
  // 1 = Lunes ... 7 = Domingo (null = cerrado)
  horarios: {
    1: { inicio: "09:00", fin: "20:00" },
    2: { inicio: "09:00", fin: "20:00" },
    3: { inicio: "09:00", fin: "20:00" },
    4: { inicio: "09:00", fin: "20:00" },
    5: { inicio: "09:00", fin: "20:00" },
    6: { inicio: "10:00", fin: "20:00" },
    7: null
  },
  servicios: [
    { nombre: "Servicio Estándar", duracionMin: 40, precio: "$12.000" },
    { nombre: "corte de cabello y barba", duracionMin: 60, precio: "18.000" }
  ]
};
