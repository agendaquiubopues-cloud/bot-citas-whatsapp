import "dotenv/config";
import express from "express";
import { procesarMensaje } from "./agent.js";

const app = express();
app.use(express.json());

const mensajesProcesados = new Set();

async function enviarMensajeWhatsApp(destinatario, texto) {
  const resp = await fetch(
    `https://graph.facebook.com/v21.0/${process.env.WHATSAPP_PHONE_ID}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: destinatario,
        text: { body: texto }
      })
    }
  );

  if (!resp.ok) {
    const detalle = await resp.text();
    console.error("Error enviando mensaje a WhatsApp:", detalle);
  }
}

app.get("/", (_req, res) => {
  res.status(200).send("AgendaQui activo y listo para WhatsApp.");
});

app.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

app.post("/webhook", async (req, res) => {
  res.sendStatus(200);

  try {
    const msg = req.body.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
    if (!msg || mensajesProcesados.has(msg.id)) return;

    mensajesProcesados.add(msg.id);
    if (mensajesProcesados.size > 500) mensajesProcesados.clear();

    if (msg.type !== "text") {
      await enviarMensajeWhatsApp(
        msg.from,
        "Por ahora solo puedo leer mensajes de texto. Escríbeme qué servicio, día u hora buscas y te ayudo al instante."
      );
      return;
    }

    const respuestaTexto = await procesarMensaje(msg.from, msg.text.body);
    await enviarMensajeWhatsApp(msg.from, respuestaTexto);
  } catch (error) {
    console.error("Error procesando webhook:", error);
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`AgendaQui escuchando en puerto ${PORT}`));
