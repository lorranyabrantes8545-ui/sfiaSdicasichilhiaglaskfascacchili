require('dotenv').config(); // Carrega o .env
const express = require("express");
const axios = require("axios");
const bodyParser = require("body-parser");

// ⚙️ Configurações
const PORT = process.env.PORT || 5000;
const EXPIRY_SECONDS = parseInt(process.env.EXPIRY_SECONDS) || 600;
const DISCORD_TOKEN = process.env.DISCORD_TOKEN;
const CHANNEL_ID = process.env.CHANNEL_ID;

// 🗃️ Armazenamento em memória
const store = new Map();

// 🔑 Gera chave
function makeKey(item) {
  if (item.jobId) return "job:" + item.jobId;
  return "msg:" + (item.id || Date.now().toString());
}

// 🧹 Limpeza periódica
setInterval(() => {
  const now = Date.now() / 1000;
  for (let [k, v] of store.entries()) {
    if (now - (v.lastSeen || 0) > EXPIRY_SECONDS) {
      store.delete(k);
    }
  }
}, 30 * 1000);

// 🚀 Servidor Express
const app = express();
app.use(bodyParser.json());

app.post("/receive", (req, res) => {
  let items = Array.isArray(req.body) ? req.body : [req.body];
  const now = Date.now() / 1000;

  items.forEach((it) => {
    const key = makeKey(it);
    if (store.has(key)) {
      const old = store.get(key);
      store.set(key, { ...old, ...it, lastSeen: now });
    } else {
      store.set(key, {
        serverName: it.serverName || "",
        moneyPerSec: it.moneyPerSec || 0,
        players: it.players || "",
        author: it.author || "",
        jobId: it.jobId || "",
        script: it.script || "",
        firstSeen: now,
        lastSeen: now,
        id: it.id || "",
      });
    }
  });

  res.json({ status: "ok", count: store.size });
});

app.get("/messages", (req, res) => {
  const now = Date.now() / 1000;
  let arr = [...store.values()].filter(
    (v) => now - (v.lastSeen || 0) <= EXPIRY_SECONDS
  );
  arr.sort((a, b) => b.lastSeen - a.lastSeen);
  res.json(arr);
});

app.listen(PORT, () => {
  console.log(`Servidor rodando em http://127.0.0.1:${PORT}`);
  startCollector();
});

// ================== Collector ==================

function parseMoneyPerSec(raw) {
  if (!raw) return 0;
  let s = raw.replace(/\*/g, "").replace(/\s+/g, "").replace("/s", "").replace("persec", "");
  let m = s.match(/\$?([0-9]+(?:\.[0-9]+)?)([KkMmBb]?)/);
  if (!m) return 0;
  let num = parseFloat(m[1]);
  let mult = { "": 1, K: 1e3, M: 1e6, B: 1e9 }[m[2].toUpperCase()] || 1;
  return Math.floor(num * mult);
}

function parseServerInfo(msg) {
  let result = {
    name: null,
    money: 0,
    script: null,
    jobId: null,
    players: null
  };

  if (!msg.embeds || msg.embeds.length === 0) return result;

  const embed = msg.embeds[0];
  const fields = embed.fields || [];

  for (let field of fields) {
    const name = (field.name || "").trim();
    const value = (field.value || "").trim();

    if (name.startsWith("🏷️ Name")) result.name = value.replace(/\*/g, "");
    else if (name.startsWith("💰 Money per sec")) result.money = parseMoneyPerSec(value.replace(/\*/g, ""));
    else if (name.startsWith("📜 Join Script (PC)")) result.script = value.replace(/`/g, "");
    else if (name.startsWith("Job ID (PC)")) result.jobId = value.replace(/`/g, "");
    else if (name.startsWith("👥 Players")) {
      const playersStr = value.replace(/\*/g, "");
      const [current, _] = playersStr.split("/");
      result.players = current;
    }
  }

  return result;
}

async function pollNewMessages() {
  let lastId = null;
  while (true) {
    try {
      let url = `https://discord.com/api/v9/channels/${CHANNEL_ID}/messages?limit=50`;
      if (lastId) url += `&after=${lastId}`;

      let r = await axios.get(url, {
        headers: { Authorization: DISCORD_TOKEN, "User-Agent": "DiscordBot (example, v0.1)" },
      });

      if (r.status === 200 && r.data.length > 0) {
        let msgs = r.data.reverse();
        for (let m of msgs) {
          let parsed = parseServerInfo(m);
          if (!parsed.jobId && !parsed.name) {
            lastId = m.id || lastId;
            continue;
          }

          let payload = {
            id: m.id,
            author: m.author?.username || "Unknown",
            serverName: parsed.name || "",
            moneyPerSec: parsed.money || 0,
            players: parsed.players || "",
            jobId: parsed.jobId || "",
            script: parsed.script || ""
          };

          try {
            await axios.post(`http://127.0.0.1:${PORT}/receive`, payload, { timeout: 6000 });
            console.log("Enviado ao localhost:", payload);
          } catch (err) {
            console.error("Falha ao enviar payload:", payload);
          }

          lastId = m.id || lastId;
        }
      }
    } catch (e) {
      console.error("Erro no poll:", e.message);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

function startCollector() {
  console.log("Collector rodando (polling incremental). Ctrl+C para sair.");
  pollNewMessages();
}
