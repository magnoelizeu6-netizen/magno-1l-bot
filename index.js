require("dotenv").config();
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  downloadMediaMessage
} = require("@whiskeysockets/baileys");
const pino = require("pino");
const ffmpeg = require("ffmpeg-static");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const TEMP = path.join(ROOT, "temp");
const AUTH = path.join(ROOT, "auth_info");
const MAX_SECONDS = Math.max(1, Number(process.env.MAX_CLIP_SECONDS || 8));
fs.mkdirSync(TEMP, { recursive: true });

const pendingImages = new Map();

function getMessageContent(message) {
  let m = message;
  while (m) {
    if (m.imageMessage || m.audioMessage || m.videoMessage || m.conversation || m.extendedTextMessage) return m;
    m = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m.viewOnceMessageV2?.message;
  }
  return null;
}
function getText(m) {
  return m?.conversation || m?.extendedTextMessage?.text || m?.imageMessage?.caption || "";
}
function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpeg, args);
    let err = "";
    proc.stderr.on("data", d => err += d.toString());
    proc.on("error", reject);
    proc.on("close", code => code === 0 ? resolve() : reject(new Error(err.slice(-2500))));
  });
}
async function start() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH);
  const sock = makeWASocket({
    auth: state,
    logger: pino({ level: "silent" }),
    printQRInTerminal: true,
    browser: ["@magno.1l", "Chrome", "1.0.0"]
  });
  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", ({ connection, lastDisconnect }) => {
    if (connection === "open") console.log("🤖 @magno.1l conectado ao WhatsApp.");
    if (connection === "close") {
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code !== DisconnectReason.loggedOut) start().catch(console.error);
      else console.log("Sessão encerrada. Apague auth_info e conecte novamente pelo QR Code.");
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;
    for (const msg of messages) {
      if (!msg.message || msg.key.fromMe || msg.key.remoteJid === "status@broadcast") continue;
      const jid = msg.key.remoteJid;
      const content = getMessageContent(msg.message);
      if (!content) continue;
      const text = getText(content).trim().toLowerCase();

      try {
        if (text === "!figsom" || text === "/figsom" || text === "!ajuda") {
          await sock.sendMessage(jid, {
            text: "🤖 *@magno.1l — Figurinhas com som*\n\n1. Envie uma imagem.\n2. Depois envie um áudio como mensagem de áudio ou arquivo.\n3. Vou juntar os dois em um vídeo MP4 curto com som.\n\nComandos: !figsom ou !ajuda\nLimite do vídeo: " + MAX_SECONDS + " segundos."
          });
          continue;
        }

        if (content.imageMessage) {
          const buffer = await downloadMediaMessage(msg, "buffer", {}, { logger: pino({ level: "silent" }) });
          const imagePath = path.join(TEMP, `${Date.now()}-${Math.random().toString(16).slice(2)}.jpg`);
          fs.writeFileSync(imagePath, buffer);
          pendingImages.set(jid, { imagePath, createdAt: Date.now() });
          await sock.sendMessage(jid, { text: "🖼️ Imagem recebida! Agora envie o áudio que você quer colocar nela." });
          continue;
        }

        if (content.audioMessage) {
          const pending = pendingImages.get(jid);
          if (!pending || Date.now() - pending.createdAt > 10 * 60 * 1000) {
            await sock.sendMessage(jid, { text: "Primeiro envie uma imagem. Depois mande o áudio. 🙂" });
            continue;
          }
          await sock.sendMessage(jid, { text: "🎬 Criando seu vídeo com som..." });
          const audio = await downloadMediaMessage(msg, "buffer", {}, { logger: pino({ level: "silent" }) });
          const audioPath = path.join(TEMP, `${Date.now()}-audio`);
          const outputPath = path.join(TEMP, `${Date.now()}-figsom.mp4`);
          const mime = content.audioMessage.mimetype || "";
          const ext = mime.includes("ogg") ? ".ogg" : mime.includes("mpeg") ? ".mp3" : mime.includes("mp4") ? ".m4a" : ".bin";
          fs.writeFileSync(audioPath + ext, audio);

          try {
            await runFFmpeg([
              "-y", "-loop", "1", "-i", pending.imagePath, "-i", audioPath + ext,
              "-t", String(MAX_SECONDS), "-vf",
              "scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black,format=yuv420p",
              "-r", "15", "-c:v", "libx264", "-preset", "veryfast",
              "-c:a", "aac", "-b:a", "96k", "-shortest", "-movflags", "+faststart",
              outputPath
            ]);
            await sock.sendMessage(jid, {
              video: fs.readFileSync(outputPath),
              mimetype: "video/mp4",
              caption: "🔊 Sua figurinha com som — @magno.1l"
            });
          } finally {
            pendingImages.delete(jid);
            for (const p of [pending.imagePath, audioPath + ext, outputPath]) {
              try { fs.unlinkSync(p); } catch {}
            }
          }
          continue;
        }
      } catch (err) {
        console.error("Erro ao processar mensagem:", err);
        await sock.sendMessage(jid, { text: "❌ Não consegui criar o vídeo. Tente outra imagem ou áudio." }).catch(() => {});
      }
    }
  });
}
start().catch(err => { console.error(err); process.exit(1); });
