const path = require("path");
const fs = require("fs");
const http = require("http");
const express = require("express");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" }
});

const PORT = process.env.PORT || 3000;
const RANKING_FILE = path.join(__dirname, "ranking.json");

app.use(express.static(path.join(__dirname, "public")));

let ranking = [];
function loadRanking() {
  try {
    if (fs.existsSync(RANKING_FILE)) {
      const raw = fs.readFileSync(RANKING_FILE, "utf8");
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) ranking = parsed;
    }
  } catch (err) {
    console.warn("No se pudo leer ranking.json, usando memoria:", err.message);
  }
}

function saveRanking() {
  try {
    fs.writeFileSync(RANKING_FILE, JSON.stringify(ranking, null, 2), "utf8");
  } catch (err) {
    console.warn("No se pudo escribir ranking.json:", err.message);
  }
}

function getTopRanking() {
  return [...ranking]
    .sort((a, b) => (b.crowns || 0) - (a.crowns || 0) || (b.wins || 0) - (a.wins || 0))
    .slice(0, 15);
}

loadRanking();

const waitingQueues = {
  football: null,
  battle: null
};
const socketRoomMap = new Map();
const chatHistory = [];

function removeFromQueues(socketId) {
  for (const mode of Object.keys(waitingQueues)) {
    if (waitingQueues[mode] && waitingQueues[mode].socket.id === socketId) {
      waitingQueues[mode] = null;
    }
  }
}

io.on("connection", (socket) => {
  console.log("Cliente conectado al chat/juego:", socket.id);
  socket.emit("ranking_update", getTopRanking());
  socket.emit("chat_history", chatHistory);

  socket.on("get_ranking", () => {
    socket.emit("ranking_update", getTopRanking());
  });

  socket.on("chat_message", (data = {}) => {
    const cleanText = String(data.text || "").trim().slice(0, 140);
    if (!cleanText) return;
    const cleanName = String(data.name || "Jugador").trim().slice(0, 16) || "Jugador";
    const msg = {
      id: String(data.id || (Date.now() + "_" + Math.random().toString(36).slice(2, 7))),
      name: cleanName,
      text: cleanText,
      time: String(data.time || new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }))
    };
    chatHistory.push(msg);
    if (chatHistory.length > 50) chatHistory.shift();
    console.log(`[CHAT] ${msg.name}: ${msg.text}`);
    io.emit("chat_message", msg);
  });

  socket.on("find_match", ({ mode, name } = {}) => {
    const safeMode = mode === "battle" ? "battle" : "football";
    const safeName = String(name || "Jugador").trim().slice(0, 16) || "Jugador";

    removeFromQueues(socket.id);
    const oldRoom = socketRoomMap.get(socket.id);
    if (oldRoom) {
      socket.leave(oldRoom);
      socket.to(oldRoom).emit("opponent_left");
      socketRoomMap.delete(socket.id);
    }

    const waiter = waitingQueues[safeMode];
    if (waiter && waiter.socket.id !== socket.id && waiter.socket.connected) {
      waitingQueues[safeMode] = null;
      const roomId = "room_" + safeMode + "_" + waiter.socket.id + "_" + socket.id;

      waiter.socket.join(roomId);
      socket.join(roomId);

      socketRoomMap.set(waiter.socket.id, roomId);
      socketRoomMap.set(socket.id, roomId);

      waiter.socket.emit("match_found", {
        roomId,
        mode: safeMode,
        role: "p1",
        opponentName: safeName
      });

      socket.emit("match_found", {
        roomId,
        mode: safeMode,
        role: "p2",
        opponentName: waiter.name
      });
    } else {
      waitingQueues[safeMode] = { socket, name: safeName };
      socket.emit("searching_match", { mode: safeMode });
    }
  });

  socket.on("match_state", (payload) => {
    const roomId = socketRoomMap.get(socket.id);
    if (!roomId) return;
    socket.to(roomId).emit("opponent_state", { payload });
  });

  socket.on("submit_crowns", ({ playerId, name, crownsAdd = 0, winsAdd = 0 } = {}) => {
    const id = String(playerId || "").trim().slice(0, 40);
    const safeName = String(name || "Jugador").trim().slice(0, 16) || "Jugador";
    const addC = Math.max(0, Math.min(10, Number(crownsAdd) || 0));
    const addW = Math.max(0, Math.min(10, Number(winsAdd) || 0));
    if (!id) return;

    let entry = ranking.find((r) => r.playerId === id);
    if (!entry) {
      entry = { playerId: id, name: safeName, crowns: 0, wins: 0 };
      ranking.push(entry);
    }
    entry.name = safeName;
    entry.crowns = (entry.crowns || 0) + addC;
    entry.wins = (entry.wins || 0) + addW;

    saveRanking();
    io.emit("ranking_update", getTopRanking());
  });

  socket.on("disconnect", () => {
    removeFromQueues(socket.id);
    const roomId = socketRoomMap.get(socket.id);
    if (roomId) {
      socket.to(roomId).emit("opponent_left");
      socketRoomMap.delete(socket.id);
    }
  });
});

server.listen(PORT, () => {
  console.log("Servidor activo en puerto " + PORT);
});