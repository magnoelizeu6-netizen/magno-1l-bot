
require('dotenv').config();

const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  downloadMediaMessage
} = require('@whiskeysockets/baileys');

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const ffmpeg = require('ffmpeg-static');
const pino = require('pino');

const logger = pino({ level: 'silent' });

const AUTH_DIR = path.join(__dirname, '..', 'auth_info');
const TEMP_DIR = path.join(__dirname, '..', 'temp');
const MAX_SECONDS = Number(process.env.MAX_CLIP_SECONDS || 8);

if (!fs.existsSync(TEMP_DIR)) {
  fs.mkdirSync(TEMP_DIR, { recursive: true });
}

const pendingImages = new Map();

async function createVideo(imagePath, audioPath, outputPath) {
  return new Promise((resolve, reject) => {
    const args = [
      '-y',
      '-loop', '1',
      '-i', imagePath,
      '-i', audioPath,
      '-t', String(MAX_SECONDS),
      '-c:v', 'libx264',
      '-tune', 'stillimage',
      '-c:a', 'aac',
      '-pix_fmt', 'yuv420p',
      '-shortest',
      '-movflags', '+faststart',
      outputPath
    ];

    const process = spawn(ffmpeg, args);

    process.on('error', reject);

    process.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error('Erro ao criar vídeo'));
    });
  });
}

async function startBot() {
  const { state, saveCreds } =
    await useMultiFileAuthState(AUTH_DIR);

  const sock = makeWASocket({
    auth: state,
    logger,
    printQRInTerminal: true,
    browser: ['Magno 1L Bot', 'Chrome', '1.0.0']
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', update => {
    const { connection, lastDisconnect } = update;

    if (connection === 'open') {
      console.log('Bot @magno.1l conectado!');
    }

    if (connection === 'close') {
      const status = lastDisconnect?.error?.output?.statusCode;

      if (status !== DisconnectReason.loggedOut) {
        startBot();
      } else {
        console.log('Sessão encerrada. Conecte novamente.');
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages }) => {
    for (const msg of messages) {
      if (!msg.message || msg.key.fromMe) continue;

      const jid = msg.key.remoteJid;
      const content = msg.message;
      const text =
        content.conversation ||
        content.extendedTextMessage?.text ||
        '';

      if (text.trim().toLowerCase() === '!ajuda') {
        await sock.sendMessage(jid, {
          text:
            '🎵 *MAGNO 1L BOT*\n\n' +
            '1. Envie uma imagem.\n' +
            '2. Depois envie um áudio.\n' +
            '3. Vou juntar os dois em um vídeo!\n\n' +
            '⏱️ Limite: ' + MAX_SECONDS + ' segundos.'
        });
        continue;
      }

      try {
        if (content.imageMessage) {
          const buffer = await downloadMediaMessage(
            msg, 'buffer', {}, { logger }
          );

          const ext =
            content.imageMessage.mimetype?.includes('png')
              ? 'png'
              : content.imageMessage.mimetype?.includes('webp')
              ? 'webp'
              : 'jpg';

          const imagePath = path.join(
            TEMP_DIR, `${Date.now()}_${Math.random()}.${ext}`
          );

          fs.writeFileSync(imagePath, buffer);

          pendingImages.set(jid, {
            imagePath,
            time: Date.now()
          });

          await sock.sendMessage(jid, {
            text: '🖼️ Imagem recebida! Agora envie o áudio.'
          });

          continue;
        }

        const audio = content.audioMessage;

        if (audio) {
          const pending = pendingImages.get(jid);

          if (!pending || Date.now() - pending.time > 600000) {
            pendingImages.delete(jid);

            await sock.sendMessage(jid, {
              text: 'Envie primeiro uma imagem e depois o áudio.'
            });

            continue;
          }

          await sock.sendMessage(jid, {
            text: '🎬 Criando seu vídeo...'
          });

          const buffer = await downloadMediaMessage(
            msg, 'buffer', {}, { logger }
          );

          const audioPath = path.join(
            TEMP_DIR, `${Date.now()}_audio`
          );

          const outputPath = path.join(
            TEMP_DIR, `${Date.now()}_video.mp4`
          );

          fs.writeFileSync(audioPath, buffer);

          await createVideo(
            pending.imagePath,
            audioPath,
            outputPath
          );

          await sock.sendMessage(jid, {
            video: fs.readFileSync(outputPath),
            mimetype: 'video/mp4',
            caption: '🎵 Vídeo criado pelo @magno.1l!'
          });

          fs.unlinkSync(pending.imagePath);
          fs.unlinkSync(audioPath);
          fs.unlinkSync(outputPath);

          pendingImages.delete(jid);
        }
      } catch (error) {
        console.error('Erro:', error);

        await sock.sendMessage(jid, {
          text: '❌ Não consegui processar essa mídia. Tente novamente.'
        });
      }
    }
  });
}

startBot().catch(console.error);
